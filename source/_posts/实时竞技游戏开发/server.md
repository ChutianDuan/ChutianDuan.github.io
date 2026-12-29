---
title: "玩家输入没按时到，权威服务器应该等吗？从 Hold Last 到固定 Tick 推进"
date: 2026-07-13 17:17:55
updated: 2026-12-29 13:58:00
categories:
  - "学习"
  - "实时竞技游戏开发"
permalink: /notes/实时竞技游戏开发/server/
series: "实时竞技游戏开发"
series_order: 4
---

第 500 帧该开始了，玩家 2 的输入仍没到。等到包来再走，另一个玩家也得等。永远沿用上一次输入，又可能让松开的射击键一直生效。Fighting 采用固定时钟，每个席位每帧必须选出一条命令，再一起推进世界。

这篇从 `lab_server` 入口跟到 [ServerRuntime](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/src/session/ServerRuntime.cpp) 和 [RoomServer](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/src/session/RoomServer.cpp)。当前 v7 用单个 libevent 线程管理房间和网络，文件录制交给单独的写线程。可配合[快照调度演示](/projects/fighting/#fight-server)观察。

## 1. “服务端权威”到底意味着相信什么？

客户端发送带 tick 的移动方向和按键。坐标、碰墙、子弹命中、冷却和伤害由 `World::Step` 算出来。权威端要回答的是“这一帧采用哪两条输入”。网络线程看到的最后两个包，未必正好对应要推进的帧。

### 1.1 房间、对局和席位

初始 `Hello` 指定房号。第一席收到等待态 `Welcome`，这时世界停在已完成的第 0 帧。第二席进入后，服务端分配新的对局号，为双方清空输入状态，发送运行态 `Welcome`。第 1 帧开始消费输入。房间号可以复用，对局号用于区分前后两局。

普通包必须匹配服务实例、房间、会话、玩家、对局、连接代次和来源。恢复连接时，新的握手可以改变地址并推进代次，晚到的旧包无法继续控制角色。这样能保留席位，又能避免把上一条连接的操作接进新会话。

### 1.2 从收到数据报到写入输入环

以房间的下一帧为基准，先验证整批命令在 −8 到 +32 的窗口内、帧号连续降序，再做每席每秒 240 包限流。限流先于重复和迟到分支。立即丢掉重复的最新序号。迟到不超过 64 个序号的旧包只允许补未执行的空洞，不能刷新 ACK 和席位活动时间。

每席有 64 个输入槽。命令写入 `tick % 64`，读取时核对槽中完整帧号，防止旧输入在编号复用后重新生效。过去帧随冗余包到达很正常，但它们没有资格修改已完成的权威结果。详见[输入包的一帧之差](/notes/实时竞技游戏开发/网络/)。

## 2. 为什么不能等到所有输入都到齐再推进？

假设 P2 在第 499 帧向右跑，之后短暂丢包。`Peer::TakeInput` 按下表选择。

| 当前帧 | 实际选择 | 最近一次真实输入 |
| --- | --- | --- |
| 499 | 使用缓冲中恰好对应的输入 | 更新为 499 |
| 500–505 | 复制 499 的命令，改成当前帧号 | 仍为 499 |
| 506 | 中性输入 | 仍为 499 |
| 507 收到新命令 | 采用 507 的输入 | 更新为 507 |

六帧约为 100 ms。短时保持能减少移动突然停下的次数，也会延后松键。如果玩家本来想停火，沿用旧命令就可能让这一帧仍有射击意图。是否真的产生弹道，还要看冷却和地图约束。

保持命令只改本次要执行的帧号。如果误把它也登记为新的真实输入，下一帧与“最近一次输入”始终只差 1，六帧上限就失去了作用。

## 3. 一段可运行的 Hold Last 示例

为了看清边界，把保持窗口缩为两帧，用单人、单轴和 16 个环槽演示。代码从第 1 帧开始，省去会话与网络层，收包窗口也缩小了。它只实现输入选择策略。

```cpp
#include <cassert>
#include <cstdint>
#include <iostream>
#include <optional>
#include <string_view>
#include <vector>

using Tick = std::uint32_t;

struct InputCmd {
    Tick tick = 0;
    int axis = 0;
};

class InputBuffer {
public:
    explicit InputBuffer(std::size_t capacity)
        : slots_(capacity == 0 ? 1 : capacity) {}

    void Put(const InputCmd& input) {
        slots_[input.tick % slots_.size()] = input;
    }

    [[nodiscard]] std::optional<InputCmd> Get(Tick tick) const {
        const auto& slot = slots_[tick % slots_.size()];
        if (!slot || slot->tick != tick) {
            return std::nullopt;
        }
        return slot;
    }

private:
    std::vector<std::optional<InputCmd>> slots_;
};

enum class InputSource { Exact, HoldLast, Default };

std::string_view Name(InputSource source) {
    switch (source) {
        case InputSource::Exact: return "exact";
        case InputSource::HoldLast: return "hold";
        case InputSource::Default: return "default";
    }
    return "unknown";
}

struct SelectedInput {
    InputCmd command{};
    InputSource source = InputSource::Default;
};

class SingleSeatDemo {
public:
    bool Submit(const InputCmd& input) {
        constexpr std::int32_t pastWindow = 2;
        constexpr std::int32_t maxLead = 3;
        const auto distance = static_cast<std::int32_t>(input.tick - tick_);

        if (distance < -pastWindow || distance > maxLead) {
            return false;
        }
        if (input.axis < -1 || input.axis > 1) {
            return false;
        }
        if (distance >= 0) inputs_.Put(input);
        return true;
    }

    SelectedInput AdvanceOneTick() {
        const SelectedInput selected = SelectInput();
        position_ += selected.command.axis;
        ++tick_;
        return selected;
    }

    [[nodiscard]] int Position() const { return position_; }

private:
    SelectedInput SelectInput() {
        constexpr Tick holdTicks = 2;

        if (const auto exact = inputs_.Get(tick_)) {
            lastApplied_ = *exact;
            lastAppliedTick_ = tick_;
            return {*exact, InputSource::Exact};
        }
        if (lastApplied_ && tick_ - lastAppliedTick_ <= holdTicks) {
            InputCmd held = *lastApplied_;
            held.tick = tick_;
            return {held, InputSource::HoldLast};
        }
        return {{tick_, 0}, InputSource::Default};
    }

    Tick tick_ = 1;
    int position_ = 0;
    InputBuffer inputs_{16};
    std::optional<InputCmd> lastApplied_;
    Tick lastAppliedTick_ = 0;
};

int main() {
    SingleSeatDemo server;

    if (server.Submit({100, 1})) return 1;  // 超出未来窗口
    if (server.Submit({1, 2})) return 1;    // 非法方向
    if (!server.Submit({1, 1})) return 1;

    for (int i = 0; i < 4; ++i) {
        const SelectedInput selected = server.AdvanceOneTick();
        std::cout << "tick=" << selected.command.tick
                  << " source=" << Name(selected.source)
                  << " position=" << server.Position() << '\n';
    }

    assert(server.Position() == 3);
}
```

把示例保存成下面命令中的源文件，用支持 C++20 的 Clang 编译。

```bash
clang++ -std=c++20 -O2 -Wall -Wextra -Wpedantic \
  authoritative_server.cpp -o authoritative_server
./authoritative_server
```

运行后可以核对这组输出。

```text
tick=1 source=exact position=1
tick=2 source=hold position=2
tick=3 source=hold position=3
tick=4 source=default position=3
```

第 4 帧即使没有新输入也完成了推进。中性命令在这个简化模型中直接停止位移。实际世界有摩擦，清空方向键并不保证当帧速度立即归零。

## 4. 一个权威 tick 从定时器走到网络经历了什么？

### 4.1 1 ms 唤醒与 60 Hz 模拟

定时器每 1 ms 唤醒一次。`TickSchedule::Poll` 第一次调用记下时间起点，之后用 `epoch + (ticks + 1) / 60` 推出下一帧应开始的时刻。若每次都从“实际回调时间”再加一帧，某次回调迟到的时间就会积到后面的所有计划里。

每次调用最多追赶 4 帧，积压保留到下次。这个上限保护事件循环，让收包仍有机会执行。停顿足够久时，积压仍要分多轮偿还，不能用一次大步长把多帧碰撞合在一起。

### 4.2 用同一帧拆开工作与等待

一次推进先清理超时席位，再为运行中的房间取双方输入、执行模拟、通知录制观察器、组装本帧要发的快照。`ServerRuntime` 发完这些报文后结束本次工作计时。收包回调另记时间。

- **工作耗时**从开始推进算到发包结束。
- **完成耗时**从原计划时刻算到发包结束，包含启动延迟。
- 单帧超过 1/60 秒就越过对应预算。回头定位某次超期时，必须看同一帧的组成，不能把几个阶段的 P99 相加。

在[同进程 Reactor 详细记录](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/PERFORMANCE.md)中，256 房最慢的那次完成用了 8.741 ms。其中 6.522 ms 在等待，工作本身占 2.219 ms，工作里发送占 1.951 ms，模拟仅 0.041 ms。只盯着模拟函数做并行化，很难直接消掉这次等待。

## 5. 快照错峰为什么让 P50 变慢？

64 个房间，每房两席，模拟 60 Hz，普通快照 30 Hz。如果全在偶数 tick 发布，发包节奏就是 128、0、128、0。近半数 tick 不发快照，工作中位数自然很小。新房间开局时选当前负载较低的相位，平衡后约为每帧 64 包。

在同一份 v7 二进制下对照，[集中发送](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/aligned.json)与[默认错峰](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/capacity-v7.json)的工作 P50 从 0.0266 升至 0.2475 ms，P99 却从 0.5052 降至 0.2629 ms。每间房每两帧仍发一次。[调度测试](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/tests/room_tests.cpp)额外检查每房快照总数和最终世界哈希。这样才能排除“少发一半快照，所以快了”的解释。

这是同进程 Reactor 的服务端推进与发送，真实 IPv4 回环，预热 5 秒后采样 30 秒，三轮各自分位数取中位数。切到客户端录制订阅后，每个订阅席位都需要 60 Hz，不能继续套用普通发布的峰值。

## 6. 为什么专门测一次 150 ms 停顿？

把机器人移到另一个进程，正式服务端开启 `--metrics`。从启动到退出计时，包含握手，不丢弃预热。三组都测三轮，工作 P99 和完成 P99 分别取三轮中位数。

| 独立服务端 | 每轮 | 工作 P99 | 完成 P99 | 每轮完成超期 |
| --- | ---: | ---: | ---: | ---: |
| [64 房](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/process64.json) | 30 秒 | 0.284 ms | 1.245 ms | 0 / 1,800 |
| [256 房](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/process256.json) | 30 秒 | 0.960 ms | 1.855 ms | 0 / 1,800 |
| [64 房，中途暂停 150 ms](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/pause.json) | 10 秒 | 0.276 ms | 52.054 ms | 9 / 600 |

报告在 Apple M5、16 GiB、Darwin arm64、AppleClang 21 Release 上运行。每房两个机器人，输入 60 Hz，普通快照 30 Hz，本机 IPv4 回环，关闭录制。默认允许 64 个房间，256 是调高配置后验证过的一档。表中的零超期只对应报告采样的三轮，主机负载和调度等待都会改变下一轮的结果，不能据此推算公网容量。

故障注入只暂停测试新启动的服务端，机器人继续发送。进程恢复后，每次推进仍很快，却已经错过了九个帧预算。如果监控只报工作 P99，就很难发现这个停顿。

### 6.1 同一台机器复跑，超期次数也会变化

2026-12-29 整理笔记时，用 [811babc 的源码](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/tools/run_process_test.py)重新编译，按上面的独立进程条件各跑三轮。机器也是 10 核 Apple M5、16 GiB、Darwin 27.3 arm64，AppleClang 21 Release。下面保留**这次复测的逐轮计数**，与前表的原报告分开。

| 复测场景 | 服务端 tick 数（按轮） | 完成超期（按轮） | 三轮权威核对 / 分叉 |
| --- | --- | --- | --- |
| 64 房，30 秒 | 1800、1800、1800 | 0、0、0 | 172,800 / 0 |
| 256 房，30 秒 | 1801、1800、1800 | 1、0、0 | 691,200 / 0 |
| 64 房，10 秒，暂停 150 ms | 600、600、600 | 8、8、9 | 56,832 / 0 |

256 房首轮最慢完成 26.631 ms，出现一次超期。独立进程从启动统计到退出，第一轮实际采了 1,801 帧。保留这个分母，才能看清超期在第几轮出现。三组都没有出现同帧权威分叉，说明这次有一帧迟到了，但两端对已经完成的结果仍然一致。

## 7. 录制如何影响一局仍在进行的对战？

### 7.1 服务端直接写盘

要复现第 500 帧，必须保存服务器最后选中的两条命令。只录网络上收到过什么，就得再猜一次包到达时与模拟时钟的相对顺序。

64 房实际写盘对照里，复用 JSON 对象把工作 P99 从 0.9035 降到 0.5110 ms，最慢一次录制阶段却仍有 21.410 ms。改为后台单写线程后，Reactor 只复制和入队，该阶段最慢 0.035 ms。后台仍需写盘，峰值 RSS 中位数增加约 2.08 MiB，关服最后三轮分别等待 6.05、16.98、26.50 ms。采样条件与错峰实验一致，额外开启服务端文件写入。参见[录制对照与来源](/projects/fighting/#fight-record)。

所有房间共用容量 4,096 的事件队列。文件先写成 `.part`，成功收尾才改名为 `.jsonl`。队列溢出时宁可留下未完成文件，也不能把缺帧录像交给回放工具。[过载测试](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/tests/replay_tests.cpp)故意把队列缩到两个槽并阻塞写线程，同时验证两房仍各推进 120 帧。

### 7.2 客户端请求录制附帧

这条路径有单独的连续确认 `recordAck`。服务端留 240 帧环形历史，每包最多补两帧。若需求已经超过历史范围，客户端从还找得到的权威状态另起一段。它不会在丢失的部分填入本地预测，也不能拿这组接收测试来说明磁盘吞吐。

## 8. 房间什么时候才能回收？

超过 10 秒没有有效活动，服务端清掉超时席位，结束旧局，通知留守一方并重建帧 0 的世界。即使 `End` 丢失，留下的客户端也会在没有有效回复时重新握手。两席都空后，从第一次观察到空房起再保留 30 秒才移除。

复现时建议先跑房间、调度和对局回放测试，再用独立进程注入停顿。下面的测试会启动临时本机回环服务，输出放在构建目录。

```bash
bin=build/vcpkg-release
ctest --test-dir "$bin" --output-on-failure -R '^lab_(room|schedule|replay)_tests$'
"$bin/lab_lifecycle_tests" 1000
for rooms in 64 256; do
  python3 -B tools/run_process_test.py --build "$bin" --rooms "$rooms" \
    --seconds 30 --repeat 3 --output "build/process$rooms.json"
done
python3 -B tools/run_process_test.py --build "$bin" --rooms 64 \
  --seconds 10 --repeat 3 --pause-ms 150 --output build/pause.json
```

[完整测试流程](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/TESTING.md)另列录制校验与长跑。要看超期后客户端怎样赶回当前进度，接着读[预测、重放与重新测时](/notes/实时竞技游戏开发/client/)。
