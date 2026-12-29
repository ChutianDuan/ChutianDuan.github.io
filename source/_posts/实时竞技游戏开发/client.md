---
title: "权威状态晚到又乱序，客户端怎样校正而不吞掉玩家输入？"
date: 2026-07-13 17:14:09
updated: 2026-12-29 13:58:00
categories:
  - "学习"
  - "实时竞技游戏开发"
permalink: /notes/实时竞技游戏开发/client/
series: "实时竞技游戏开发"
series_order: 5
---

玩家已经走到第 104 帧，屏幕上的角色还在向右移动。这时第 101 帧的权威快照到了。直接覆盖当前画面，接下来的三帧操作就像被吞掉了。随后又来了第 99 帧，难道还要再退一次？

读 Fighting v7，我会同时记下三个编号。`authTick_` 是已接受的权威进度，`nextTick_` 是本地下一条输入，`sequence_` 是发送序号。纠正历史、判断乱序和估算往返时间分别要用它们。

## 1. 客户端为什么不能只保存“当前位置”？

[客户端入口](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/apps/client_main.cpp)依次读取非阻塞 UDP、把来源检查结果交给会话、采集键盘输入并调用 `Update`、发送待发包，最后通过 `Display(now)` 取一份用于绘制的副本。回滚规则在 [ClientSession](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/src/session/ClientSession.cpp) 中，测试可以只提供时间和字节序列，完全绕过窗口。

| 保存的对象 | 用途 | 缺失时的后果 |
| --- | --- | --- |
| 本地输入环 | 重新执行玩家已经按过的操作 | 无法重建原有操作，需要请求同步 |
| 预测状态环 | 找回同一帧比较，统计位置误差 | 无法证明可跳过重算，仍可从权威快照开始 |
| 权威帧号与哈希 | 对同一局、同一帧做一致性核对 | 容易拿两个不同时间点做比较 |
| 输入和控制包发送记录 | 把回显序号匹配到实际发包时间 | 不能用这个回复估算 RTT |
| 远端显示样本 | 给渲染端插值 | 到达抖动更容易在画面上显现 |

输入历史和预测状态历史默认各保留 256 帧。发包时间另有两个环，分别容纳 512 条输入和 64 条控制记录。取槽时都要核对完整编号。

## 2. 一个包到达后，为什么必须先过三道门？

### 2.1 来源和会话

客户端检查对端地址，再解码数据报。身份包含服务实例、房间、会话、对局、玩家、凭证和连接代次。即使两局都是 P1，上一局的消息也不能直接用到现在。录制标志和地图也要匹配。

### 2.2 回复和当前阶段

普通 `State` 只在对战中推进。`Sync` 要对应当前重同步请求。等待或重新握手期间，客户端按 250 ms 周期重试控制包，先暂停本地预测。连续 1 秒没有有效回复时启动重新握手。

### 2.3 已完成的权威帧

第 101 帧已经采纳，再来的普通第 101 帧算重复，第 99 帧算迟到。两者都不能让世界倒退或刷新活跃时间。一个容易忽略的顺序是，已通过身份检查的旧包仍可能捎带缺失的连续录制附帧，所以先检查附帧，再决定是否推进预测世界。

## 3. 应用新的 State，拒绝晚到的旧 State

用独立的 C++20 程序，把世界缩成一维整数位置。为突出帧区间，示例只检查三个身份字段，使用短序列和普通大小比较。工程代码还处理编号回绕、逐字段比较、未来快照与重新同步。

```cpp
#include <cassert>
#include <cstdint>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <unordered_map>

using Tick = std::uint32_t;

struct InputCmd {
    Tick tick = 0;
    int axis = 0;
};

struct Snapshot {
    Tick tick = 0;  // 已经处理完的输入 tick
    int position = 0;
};

struct StatePacket {
    std::uint64_t sessionId = 0;
    std::uint32_t matchId = 0;
    std::uint8_t playerId = 0;
    Snapshot state{};
};

class World {
public:
    void Step(const InputCmd& input) {
        state_.tick = input.tick;
        state_.position += input.axis;
    }

    void Restore(const Snapshot& snapshot) {
        state_ = snapshot;
    }

    [[nodiscard]] Snapshot Save() const {
        return state_;
    }

private:
    Snapshot state_{};
};

class PredictiveClient {
public:
    PredictiveClient(std::uint64_t sessionId,
                     std::uint32_t matchId,
                     std::uint8_t playerId)
        : sessionId_(sessionId), matchId_(matchId), playerId_(playerId) {}

    void Predict(int axis) {
        const InputCmd input{nextTick_, axis};
        inputHistory_.insert_or_assign(nextTick_, input);
        world_.Step(input);
        stateHistory_.insert_or_assign(nextTick_, world_.Save());
        ++nextTick_;
    }

    bool ApplyAuthoritative(const StatePacket& packet) {
        if (packet.sessionId != sessionId_ ||
            packet.matchId != matchId_ ||
            packet.playerId != playerId_) {
            return false;
        }
        if (lastAuthoritativeTick_ &&
            packet.state.tick <= *lastAuthoritativeTick_) {
            return false;  // 重复包或乱序旧包
        }
        if (packet.state.tick >= nextTick_) {
            return false;  // 示例不接受超出本地预测进度的快照
        }

        const auto predicted = stateHistory_.find(packet.state.tick);
        // 在这个一维模型里，除了帧号，只有位置会影响下一步。
        if (predicted != stateHistory_.end() &&
            predicted->second.position == packet.state.position) {
            lastAuthoritativeTick_ = packet.state.tick;
            return true;
        }
        ++rollbackCount_;

        world_.Restore(packet.state);
        stateHistory_.insert_or_assign(packet.state.tick, packet.state);

        for (Tick tick = packet.state.tick + 1; tick < nextTick_; ++tick) {
            const auto input = inputHistory_.find(tick);
            if (input == inputHistory_.end()) {
                throw std::runtime_error("missing input required for replay");
            }
            world_.Step(input->second);
            stateHistory_.insert_or_assign(tick, world_.Save());
        }

        lastAuthoritativeTick_ = packet.state.tick;
        return true;
    }

    [[nodiscard]] Snapshot Current() const { return world_.Save(); }
    [[nodiscard]] std::uint32_t RollbackCount() const { return rollbackCount_; }

private:
    std::uint64_t sessionId_;
    std::uint32_t matchId_;
    std::uint8_t playerId_;
    Tick nextTick_ = 1;
    World world_{};
    std::unordered_map<Tick, InputCmd> inputHistory_;
    std::unordered_map<Tick, Snapshot> stateHistory_;
    std::optional<Tick> lastAuthoritativeTick_;
    std::uint32_t rollbackCount_ = 0;
};

int main() {
    PredictiveClient client{1001, 7, 1};
    for (int i = 0; i < 5; ++i) {
        client.Predict(1);
    }
    std::cout << "before=" << client.Current().position << '\n';

    const StatePacket fresh{1001, 7, 1, Snapshot{3, 2}};
    const bool freshApplied = client.ApplyAuthoritative(fresh);
    std::cout << "after_fresh_state=" << client.Current().position << '\n';

    const StatePacket stale{1001, 7, 1, Snapshot{2, 100}};
    const bool staleApplied = client.ApplyAuthoritative(stale);
    std::cout << std::boolalpha
              << "fresh_state_applied=" << freshApplied << '\n'
              << "stale_state_applied=" << staleApplied << '\n'
              << "rollback_count=" << client.RollbackCount() << '\n';

    assert(freshApplied);
    assert(!staleApplied);
    assert(client.Current().position == 4);
    assert(client.RollbackCount() == 1);
    const StatePacket matching{1001, 7, 1, Snapshot{4, 3}};
    if (!client.ApplyAuthoritative(matching)) return 1;
    assert(client.Current().position == 4);
    assert(client.RollbackCount() == 1);
}
```

把示例保存成下面命令中的源文件，用支持 C++20 的 Clang 编译。

```bash
clang++ -std=c++20 -O2 -Wall -Wextra -Wpedantic \
  predictive_client.cpp -o predictive_client
./predictive_client
```

运行后可以核对这组输出。

```text
before=5
after_fresh_state=4
fresh_state_applied=true
stale_state_applied=false
rollback_count=1
```

### 3.1 为什么结果是 4

本地完成第 1 到 5 帧，`nextTick = 6`。权威第 3 帧的位置为 2。恢复后只重演第 4 和 5 帧，每帧加 1，于是得到 4。接下来即使第 2 帧声称位置为 100，也没有资格覆盖它。

最后再提交一条第 4 帧的位置 3，正好等于重算后的历史，计数保持为 1。示例的 `rollback_count` 只表示该小程序走了几次恢复分支，实际客户端有更细的统计。

## 4. 真实快照怎样决定是否重放？

### 4.1 先判断重放是否可行

普通快照完成于 T，本地下一帧为 N，待重放区间是 `[T + 1, N)`。若权威快照比本地已完成帧还新，或者收到了请求对应的 `Sync`，直接以快照重建历史，从 T + 1 继续。

否则先验证区间。多于 120 帧，或者缺少任意必要的本地输入，就发起 `Resync`。先检查再提交权威进度，可以避免恢复一半才发现没有输入、又无法回到原来的状态。

### 4.2 再比较同一帧

若历史里保留着 T，就逐字段比较地图、角色和弹道。只有全部一致才保留预测结果，更新 `exactMatches` 和 `skippedReplayFrames`。这条路径仍会提交权威进度和处理有效的序号回显。

状态不同或历史中的 T 已被覆盖时，先恢复 T，再按原顺序推进后续输入，并逐帧覆盖新的历史。完整示例见[五帧预测窗口](/projects/fighting/#fight-prediction)。

### 4.3 哪里来的远端输入

本地输入从环里读。远端的动作按当时快照推断，每个轴的速度绝对值大于 0.1 就取速度方向，否则置零。对手在受击硬直时停止推测移动。客户端不会凭空猜一次新的开火，但已存在的弹道仍持续推进。

这里没有套用服务器的六帧保持策略。服务器能看到上一条真实输入，客户端观察到的是对手当前状态，两者的信息并不相同。

## 5. 为什么链路变好以后按键反而失效？

### 5.1 提前量如何估计

每个可匹配的回复给出一次 RTT 样本。最近 64 个样本提供 P50、P95，波动越大，客户端给未来输入多留一点时间。以秒为单位，可以把目标提前帧数写成下面的表达式。

```text
base = (最近一次 RTT + P95 − P50) / 2
targetLead = clamp(ceil(base / (1/60)) + 2, 2, 56)
```

实际推进还会估计最新权威快照在路上和本地停留了多久。一次 `Update` 最多追 4 帧，每帧生成一个携带最近最多 4 条命令的包。前一个 4 限制补帧工作，后一个 4 提供输入冗余。

### 5.2 下行有进展，上行没被接收

高 RTT 突然下降时，按旧估计生成的输入可能超过服务端未来 32 帧的接收窗口。快照仍源源不断地到达，如果只检查是否收到回包，客户端就会一直误以为链路正常。

v7 在两种情况下主动重新测时。服务端发现新输入超前，在下次正常快照里带提示。客户端还会检查有待确认输入、下行仍活跃、输入 ACK 却停滞的组合。稳态窗口为 350 ms，首次发送额外留出 1.5 倍 RTT。收到匹配的 `Sync` 后清理旧的往返时间样本，从新时钟继续。

[恢复开关对照](/projects/fighting/#fight-recovery)的默认 56 帧上限组覆盖 10 种 RTT 和 5 个种子。关闭恢复时 20 组失败，开启后全部 50 组恢复。实验观察的是延迟恢复正常后，两边的新命令何时重新进入服务端。极端延迟期间仍可能大量使用中性输入。

### 5.3 上行和下行一样慢吗？

只测对称 RTT 还漏掉一种情况。上行 10 ms、下行 490 ms 与反过来的链路，往返都要 500 ms，但输入进入服务器和状态返回客户端的时机完全不同。

[不对称链路记录](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/asymmetric.json)固定提前上限为 56 帧，测试 11 种上下行组合，每组使用 5 个种子。每次运行 900 帧，丢包 5%、抖动 20 ms、乱序 2%、重复 1%，最后接 60 帧健康网络。55 轮均恢复，双端新输入被接收的最长时间为 133.33 ms。

检查这类问题要同时看 `recoveryMs` 和 `inputRecoveryMs`。前者回答双方是否重新看到权威进度，后者回答服务器是否重新收到了两席的新输入。两项都从网络恢复时开始计时。

## 6. 怎样读客户端指标？

| 计数 | 回答的问题 |
| --- | --- |
| corrections | 同帧本地位置误差大于 0.5 mm 的次数 |
| exactMatches | 逐字段比较后直接沿用预测的次数 |
| replayFrames | 实际重新执行了多少帧 |
| ackStalls | 下行仍有效、上行确认停滞触发了多少次恢复 |
| resyncs / reconnects | 同局重同步和重新握手的发生情况 |

[回归测试](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/tests/prediction_tests.cpp)把本地横坐标改变 0.0001 米，仍低于校正统计阈值，却足以要求重算。另一个用例只改对手射击冷却，也能改变未来。诊断时把“画面上明显的误差”和“模拟状态是否完全一致”分开，才能解释为什么计数为零仍有重放。

```bash
bin=build/vcpkg-release
"$bin/lab_prediction_tests"
ctest --test-dir "$bin" --output-on-failure -R '^lab_(link|asymmetric)_recovery$'
```

当同一帧的预测和权威状态已对齐，画面仍能看到轻微位移，下一步要看[显示副本和远端插值](/notes/实时竞技游戏开发/渲染/)。
