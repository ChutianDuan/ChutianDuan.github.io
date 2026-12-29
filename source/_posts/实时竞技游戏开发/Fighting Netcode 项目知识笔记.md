---
title: "按键必须等服务器确认吗？从一次预测错误讲清 Rollback Netcode"
date: 2026-07-13 17:09:40
updated: 2026-12-29 13:58:00
categories:
  - "学习"
  - "实时竞技游戏开发"
permalink: /notes/实时竞技游戏开发/fighting-netcode-项目知识笔记/
series: "实时竞技游戏开发"
series_order: 1
---

按下方向键时，往返时延如果有 100 ms，等服务器回包才移动，手感至少慢六个 60 Hz 的逻辑帧。Fighting 在本地先执行这次操作。服务器按自己的时钟处理双方输入，返回完整状态。客户端回头核对同一帧，只有需要纠正时才重算后续历史。

[逐帧查看一次校正](/projects/fighting/#fight-prediction) · [查看 v7 工程架构](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/ARCHITECTURE.md)

## 1. 为什么“只同步角色坐标”解决不了问题？

两名玩家隔着迷宫里的一堵墙。P1 向右移动并射击，P2 正好在转角停下。假如客户端只报告自己到达了哪个格子，服务端很难从终点还原移动途中是否碰墙、冷却是否结束、子弹先碰到了谁。

所以双方发给服务器的是**带帧号的操作意图**。在内存中，命令的关键字段如下。

```cpp
using Tick = std::uint32_t;

struct InputCmd {
    Tick tick = 0;
    std::uint16_t buttons = 0;
    std::int8_t moveX = 0;
    std::int8_t moveY = 0;
};
```

服务端选择双方输入，用同一套规则计算位置、伤害和弹道。内存中的 `buttons` 是 16 位，v7 编码时只写 8 位。字段顺序、范围与字节序由[协议](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/PROTOCOL.md)规定，不能靠结构体的内存布局推断。

## 2. Tick 为什么是整条链路的坐标系？

`tick = T` 表示世界已经执行完第 T 帧，`nextTick = T + 1` 才是下一条待消费的输入。初始状态为 0，第一条输入是 1。服务器、客户端历史和对局录像共用这个约定。

| 收到快照时的问题 | 应查看的进度 |
| --- | --- |
| 服务端走到哪里 | 快照里已完成的帧号 T |
| 哪一帧能用来比较 | 本地保存的 T 帧状态 |
| 重算从哪里开始 | T + 1 对应的输入 |
| 重算到哪里结束 | 校正前的 nextTick − 1 |
| 哪个输入包已被接受 | State 回显的 sequence，独立于上述帧号 |

每次 `Step` 固定推进 1/60 秒。显示器可以每秒刷新 144 次，网络也可能一批到达多个包。真实时间决定该执行几次逻辑步，模拟使用的步长保持不变。

## 3. 预测错了一帧，怎样回到正确历史？

把迷宫缩成一条直线。客户端连续五帧向右，预期位置为 5。为了稳定复现分歧，我让服务器在第 3 帧采用中性命令。这个教学例子直接指定输入，真实房间遇到丢包时还会执行短时保持策略。

```cpp
#include <cassert>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <vector>

using Tick = std::uint32_t;

struct InputCmd {
    Tick tick = 0;
    int axis = 0;  // -1、0、1
};

struct Snapshot {
    Tick nextTick = 1;  // 该快照下一次应消费的输入 tick
    int position = 0;
};

class World {
public:
    void Step(const InputCmd& input) {
        if (input.tick != state_.nextTick) {
            throw std::logic_error("input tick does not match world tick");
        }
        state_.position += input.axis;
        ++state_.nextTick;
    }

    [[nodiscard]] Snapshot Save() const {
        return state_;
    }

    void Restore(const Snapshot& snapshot) {
        state_ = snapshot;
    }

private:
    Snapshot state_{};
};

int main() {
    const std::vector<InputCmd> localHistory{
        {1, 1}, {2, 1}, {3, 1}, {4, 1}, {5, 1}
    };

    World client;
    for (const InputCmd& input : localHistory) {
        client.Step(input);  // 不等待网络，立即预测
    }
    const int predictedBeforeCorrection = client.Save().position;

    World server;
    server.Step(localHistory[0]);
    server.Step(localHistory[1]);
    server.Step({3, 0});  // 注入第 3 帧分歧，让权威位置少走一步
    const Snapshot authoritative = server.Save();

    client.Restore(authoritative);
    for (Tick tick = authoritative.nextTick;
         tick <= localHistory.size();
         ++tick) {
        client.Step(localHistory[tick - 1]);
    }

    // 服务端也按顺序完成第 4、5 帧。
    server.Step(localHistory[3]);
    server.Step(localHistory[4]);

    std::cout << "predicted_before=" << predictedBeforeCorrection << '\n'
              << "authoritative_at_tick_3=" << authoritative.position << '\n'
              << "corrected_after_replay=" << client.Save().position << '\n';

    assert(client.Save().nextTick == server.Save().nextTick);
    assert(client.Save().position == server.Save().position);
}
```

把示例保存成下面命令中的源文件，用支持 C++20 的 Clang 编译。

```bash
clang++ -std=c++20 -O2 -Wall -Wextra -Wpedantic \
  rollback_demo.cpp -o rollback_demo
./rollback_demo
```

运行后可以核对这组输出。

```text
predicted_before=5
authoritative_at_tick_3=2
corrected_after_replay=4
```

数组下标 0 存的是第 1 帧的输入。权威快照已经包含第 3 帧的结果。若从第 3 帧再走一遍，程序可能碰巧恢复到预测前的位置 5，却和权威结果多差一步。

## 4. 这次回滚的数据是怎样流动的？

| 已完成帧 | 0 | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- | --- |
| 本地预测位置 | 0 | 1 | 2 | 3 | 4 | 5 |
| 权威位置 | 0 | 1 | 2 | 2 | 3 | 4 |
| 收到第 3 帧后的操作 | 保留 | 保留 | 保留 | 恢复 2 | 重算到 3 | 重算到 4 |

### 4.1 相同的输入还需要相同的起点

`World::Step` 会修改世界。只要初始状态、全体输入、固定步长、执行顺序和数值环境一致，就可以逐帧复核。把窗口事件、系统时间或异步完成顺序直接读进模拟，就很难在另一次运行中还原它们。

位置看起来相同的两个人，射击冷却可能差一帧。漏掉一个冷却计数，分歧就会在下一次开火时出现。[模拟篇](/notes/实时竞技游戏开发/模拟/)用一次丢失瞄准方向的恢复演示这个问题。

### 4.2 历史被覆盖时，先区分缺的是什么

v7 客户端默认保留 256 帧。环形历史按 `tick % capacity` 选槽位，还要核对槽内完整帧号。第 10 和 266 帧会落到同一槽。

- 找不到 T 的预测状态，但后续输入齐全，仍能以权威 T 为起点重放。
- 缺少某一条必要输入，或需要重放超过 120 帧，客户端发起 `Resync`。补一个猜测的本地按键会悄悄改变历史。
- 如果同帧完整状态逐字段一致，直接保留后续预测，同时提交权威进度与输入确认。

## 5. 从一条按键走到可复核的一局

### 5.1 服务端可以提前接收，不能修改过去

两名玩家用 `Hello` 进入同一房间。先到的一方收到等待中的 `Welcome`，第二席加入后双方收到运行态快照。每个房间有一个权威世界，普通快照每秒发送 30 次，房间之间错开发送。

客户端一次携带最近最多 4 帧输入。旧序号在允许范围内可以补齐还没执行的空位。轮到某帧仍没有命令时，服务端最多沿用最近实际采用的真实输入 6 帧，之后切换到中性输入。已经推进的权威世界不会因为迟到包倒退。

### 5.2 预测、显示和录制分别保留什么

[客户端](/notes/实时竞技游戏开发/client/)保存本地操作和预测状态。重算时根据远端状态估计动作，渲染只在副本上调整显示位置。放进录像的是服务器实际采用的两条输入，包括保持和中性输入。这样复盘时无需重演当时的网络到达顺序。

| 要排查的问题 | 优先从哪里开始 |
| --- | --- |
| 为什么连发 4 帧仍会漏键 | [协议与输入窗口](/notes/实时竞技游戏开发/网络/) |
| 为什么有时计算很快，完成却超期 | [服务端时钟与录制](/notes/实时竞技游戏开发/server/) |
| 为什么画面在动，模拟哈希没变 | [显示副本与录像验证](/notes/实时竞技游戏开发/渲染/) |

## 6. 怎样确认省掉的重放确实安全？

[预测回归测试](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/tests/prediction_tests.cpp)把同一批 3,000 份快照送给两端。两端都已预测到 T + 5。参考端只留五个槽，恰好覆盖了 T，但接下来的五条输入都在，所以每次都重算。默认端可以找回 T，逐字段核对后再决定。

| 同报文对照 | 重放帧数 | 验证方式 |
| --- | ---: | --- |
| 参考端 | 15,000 | 3,000 次都走五帧 |
| 默认端 | 3,395 | 2,321 次命中，其余 679 次各走五帧 |

测试逐步比对发送的字节、权威帧哈希和预测终态。这里减少 77.4% 的是**重新执行的帧数**。网络时延和整轮工作耗时都有自己的测量方法，见[同负载版本对比](/projects/fighting/#fight-bench)。

## 7. 如何复现和定位问题？

在 Fighting 仓库根目录，先按[构建说明](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/README.md)准备 vcpkg 和 CMake 预设。完整构建包含 SDL2 与 SDL2_ttf。只查服务端时可以用文档中的 headless 预设。

```bash
cmake --preset vcpkg-release
cmake --build --preset build-release
ctest --preset test-release
bin=build/vcpkg-release
"$bin/lab_prediction_tests"
"$bin/lab_network_lab" --matrix --ticks 3000 --seed 42 --json build/matrix.json
```

同报文回归先回答校正逻辑有没有改错。虚拟网络再引入丢包、乱序与抖动。独立进程回环最后验证真实 socket 与调度等待。三类测试的输入条件不同，排查时先找到最早发生差异的那一层。

### 7.1 把偶发问题留成可以重新执行的记录

虚拟网络还做了两次更长的检查。两组双向对称，结束后均追加 60 个健康 tick。按同一输入、链路设置和种子重新跑时，对照事件和功能统计，排除机器实际花在重放上的时间。

| 场景 | 链路与种子 | 同帧权威核对 / 分叉 |
| --- | --- | ---: |
| [强干扰 6,000 tick](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/weak.json) | RTT 200 ms，丢包 12%、抖动 45 ms、乱序 7%、重复 4%，种子 97 | 4,218 / 0 |
| [长跑 100 万 tick](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/results/million.json) | RTT 150 ms，丢包 5%、抖动 20 ms、乱序 2%、重复 1%，种子 42 | 925,534 / 0 |

短场景保存事件和输入，可逐项核对。百万帧场景保存摘要，重新执行后检查摘要和统计。后者省下大量存储，但仅凭摘要找不到第一个不同的按键。这两次用的是注入时钟，无法代替长时间真实回环运行。

本文对应 [Fighting v7 的测试清单](https://github.com/ChutianDuan/Fighting/blob/811babc1de3350f79fbf0b53200849de3b8d99e2/docs/TESTING.md)。当前运行路径在 `src/session`，仓库另留 `lab_teaching` 供早期课程使用。读源码时从 `apps/server_main.cpp` 和 `apps/client_main.cpp` 跟进，能直接走到本系列描述的对战逻辑。
