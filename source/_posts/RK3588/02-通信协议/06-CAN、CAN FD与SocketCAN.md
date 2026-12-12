---
title: "CAN、CAN FD 与 SocketCAN"
date: 2026-10-23 15:59:21
updated: 2026-10-23 15:59:21
categories:
  - "学习"
  - "RK3588"
  - "02-通信协议"
permalink: /notes/rk3588/02-通信协议/06-can-can-fd与socketcan/
series: "RK3588"
series_order: 9
---

从控制器、收发器、报文与仲裁，学到 Linux 收发和故障恢复。物理层以常见高速 CAN 线性总线为例；真实设备号、接线和 FD 能力以目标板资料为准。文中的 vcan 仅验证软件路径，本文未连接真实 CAN 硬件。

## 学习重点

| 知识点                 | 重要程度 | 工程问题             |
| ------------------- | ---- | ---------------------- |
| 1. CAN 硬件架构         | 必须   | CAN 控制器和收发器有什么区别？      |
| 2. CAN 帧结构          | 必须   | ID、DLC、CRC、ACK 分别做什么？  |
| 3. 总线仲裁             | 必须   | 两个节点同时发送会发生什么？         |
| 4. 位同步与位时序          | 重要   | 没有时钟线如何同步？SJW 是什么？     |
| 5. ACK 应答机制         | 必须   | 为什么 CAN 发送失败会一直重发？     |
| 6. 错误检测与 Bus-Off    | 必须   | CAN 总线出错如何恢复？          |
| 7. 终端电阻与拓扑          | 必须   | 为什么总线两端要接 120Ω？        |
| 8. CAN 与 CAN FD     | 重要   | 为什么 CAN FD 可以传输 64 字节？ |
| 9. 实时性与优先级          | 重要   | 高优先级报文一定能立即发送吗？        |
| 10. Linux SocketCAN | 必须   | 如何在 RK3588 上收发 CAN 数据？ |

下面按照实际数据从应用程序发送到另一个设备的过程来解释。

## CAN 的硬件架构：控制器和收发器不是一回事

通信链路逻辑示意。终端电阻应跨接 CAN_H 与 CAN_L，位于总线物理两端。

### CAN 控制器负责协议

CAN Controller 负责：

- 构造和解析 CAN 帧。
- ID 仲裁、CRC 计算与验证。
- 位填充、位时序及 ACK 处理。
- 检测错误、维护错误计数器。
- 通过中断和缓冲区与 CPU 通信。

例如，在 Linux 上调用：

```cpp
write(socket_fd, &frame, sizeof(frame));
```

应用程序并不需要自己编写代码，逐位控制 CAN_H、CAN_L 的电平。

CAN 控制器会负责把帧转换成相应的串行位流。

### CAN 收发器负责电气信号转换

CAN Transceiver 负责：

```text
发送：
CAN Controller 的 TX
        ↓
CAN Transceiver
        ↓
CAN_H / CAN_L 差分信号

接收：
CAN_H / CAN_L 差分信号
        ↓
CAN Transceiver
        ↓
CAN Controller 的 RX
```

对于典型高速 CAN 收发器：

| 状态   | CAN_H  | CAN_L  | 差分电压 |
| ---- | ------ | ------ | ---- |
| 隐性 1 | 约 2.5V | 约 2.5V | 约 0V |
| 显性 0 | 约 3.5V | 约 1.5V | 约 2V |

这些是典型示意值，不是所有收发器的固定输出电压。

重点：RK3588 即使集成 CAN 控制器，也不代表其 CAN TX/RX 引脚能直接接 CAN_H/CAN_L。 通常仍然需要外部收发器，并确认板级引脚复用、设备树和驱动配置。

## CAN 数据帧：为什么不需要设备地址？

标准 CAN 帧使用 11 位标识符，扩展 CAN 帧使用 29 位标识符。

这里最重要的概念是：

CAN ID 首先表示报文标识和仲裁优先级，不是协议强制定义的接收设备地址。

例如，一个系统设计成：

```text
0x100：电机转速
0x101：电机温度
0x200：运动控制指令
0x300：设备故障状态
```

当设备 A 发送 `0x100` 时，其他节点都能在物理总线上看到这条报文。不同节点根据接收过滤规则，决定是否接收和处理这条信息。

这和 I²C 的设备地址有本质区别。

### 经典 CAN 标准数据帧的结构

| 字段   | 主要作用              |
| ---- | ----------------- |
| SOF  | 标记帧开始，供节点硬同步      |
| ID   | 标识报文，参与仲裁         |
| RTR  | 经典 CAN 中区分数据帧和远程帧 |
| IDE  | 标识标准帧或扩展帧格式       |
| DLC  | 声明数据长度            |
| DATA | 传输应用数据            |
| CRC  | 检查传输错误            |
| ACK  | 接收节点应答            |
| EOF  | 标记帧结束             |

经典 CAN 数据帧最大有效载荷为 8 字节；CAN FD 则可以达到 64 字节。

### 8 字节数据能传什么？

例如发送电机信息：

```text
CAN ID = 0x100

DATA:
01 2C 00 64 32 01 00 00
```

我们可以在应用协议里约定：

| 字节  | 含义   | 解析方法                |
| --- | ---- | ------------------- |
| 0–1 | 电机转速 | 0x012C = 300 rpm    |
| 2–3 | 电流   | 0x0064 × 0.01 = 1 A |
| 4   | 温度   | 0x32 = 50°C         |
| 5   | 运行状态 | 0x01 = 运行           |
| 6–7 | 预留   | 后续扩展                |

注意这些数据类型、字节序、缩放系数和含义都需要由应用层约定。

CAN 本身不知道 `01 2C` 代表转速还是温度。

这也是为什么在实际工业通信中，还需要 CANopen、J1939 或厂商私有协议等上层规范。

## 逐位仲裁：0 为什么能压过 1

高速 CAN 的总线逻辑中，显性位为 0，隐性位为 1。多个正常节点在允许的仲裁阶段同时发送时，总线表现为显性优先；发送器一边发送，一边监测总线。

以两个 **11 位标准数据帧** 同时开始为例，标识符按最高位先发：

```text
ID 位：    10 9 8 7 6 5 4 3 2 1 0
A 0x100：   0 0 1 0 0 0 0 0 0 0 0
B 0x180：   0 0 1 1 0 0 0 0 0 0 0
                     ↑
总线在 ID7 为 0；B 想发 1 却读到 0，知道自己失去仲裁。
A 继续发送，B 停止发送并转为接收，之后再竞争。
```

因此同格式标准数据帧之间数值更小的 ID 优先。仲裁失败不是传输错误，不需要发错误帧破坏获胜报文；这叫“非破坏性仲裁”。例子是逻辑推演，vcan 不模拟这个物理竞争过程；原理见 [TI CAN 入门的 Arbitration 小节](https://www.ti.com/lit/an/sloa101b/sloa101b.pdf)。

还有三个边界：

- 经典 CAN 相同 ID 下，数据帧的 RTR 为 0，远程帧的 RTR 为 1，数据帧优先；CAN FD 不支持远程帧。
- 标准帧与扩展帧具有相同前 11 位时，还要比较 SRR、RTR、IDE 等字段，标准格式优先；不能把 29 位 ID 与 11 位 ID 直接按一个整数比较。
- 两个节点发送相同仲裁字段、不同数据，不能靠数据阶段继续“正常仲裁”。差异会触发错误检测，系统应约定报文的发送者与载荷语义，避免冲突。

## ACK 应答：为什么只有一个 CAN 节点会发送失败？

这是 CAN 最值得深入理解的机制之一。

### ACK 是怎样产生的？

假设总线上有三个节点：

```text
节点 A：发送 ID=0x100 的报文

节点 B：正确接收报文
节点 C：正确接收报文
```

在数据帧的 ACK Slot 中：

1. 发送节点 A 发送隐性位 `1`。
2. 正确接收报文的节点 B、C 可以发送显性位 `0`。
3. A 读取到总线上的 `0`。
4. A 确认至少有一个接收节点对本帧作出 ACK。

注意：ACK 不包含接收节点地址，也不能说明究竟是 B 还是 C 应答的。

正常接收模式下，如果 B 正确接收，但应用层没有读取这个报文，B 的 CAN 控制器仍会按协议完成 ACK。接收过滤通常不决定是否 ACK；listen-only / silent 监听模式则不会主动 ACK。必须按控制器模式解释测试结果。

### 如果只有一个节点呢？

假设只有 A：

```text
节点 A：发送数据
    ↓
没有其他节点进行 ACK
    ↓
ACK Slot 保持 1
    ↓
A 检测到 ACK Error
    ↓
触发错误处理
    ↓
通常自动尝试重传
```

这也是为什么测试真实 CAN 时，单独连接一个 CAN 控制器，经常会观察到发送异常。

有一个重要的区别：CAN 控制器确认数据帧被接收，不等于应用程序确认业务指令执行成功。

例如：

```text
RK3588 发送：电机转速设为 300 rpm
          ↓
电机控制器接收并在 CAN 层 ACK
          ↓
电机实际执行失败
```

此时 CAN 帧的 ACK 可能已经成功。

所以工业应用还需要设计应用层响应：

```text
0x200：设置转速 300 rpm
0x201：控制器返回执行结果
0x202：控制器周期上报实际转速
```

这相当于在通信可靠性之外，增加业务可靠性。

## CAN 为什么能够检测错误？

CAN 的可靠性不只是 CRC。

它主要使用五类错误检测机制。

| 错误类型        | 触发条件                 | 例子         |
| ----------- | -------------------- | ---------- |
| Bit Error   | 发送值与监测值不一致，且不属于规定的例外 | 发送 0，却读到 1 |
| Stuff Error | 位填充规则被破坏             | 应该插入反向位但没有 |
| CRC Error   | 计算的 CRC 与接收值不符       | 数据受到干扰     |
| Form Error  | 固定格式字段出现非法电平         | EOF 格式错误   |
| ACK Error   | 没有检测到接收节点 ACK        | 只有一个节点工作   |

### 位填充（Bit Stuffing）是什么？

CAN 需要不断出现电平跳变，以修正本地时钟误差。

但假设数据长这样：

```text
00000000000000000000
```

接收端可能很长时间都检测不到跳变沿。

因此经典 CAN 规定，在适用的帧区域，连续发送 5 个相同极性的位后，自动插入一个相反极性的填充位。

例如：

```text
原始数据：
0 0 0 0 0 0 1

经过位填充：
0 0 0 0 0 1 0 1
          ↑
        填充 1
```

接收端会识别并移除填充位，恢复原始位流。

有两个作用：

- 增加电平跳变机会，帮助位重同步。
- 检测非法连续位序列，提高错误检测能力。

位填充规则不是对 CAN 帧的所有字段无差别应用。例如经典 CAN 的 CRC Delimiter、ACK 和 EOF 等区域有自己的格式规则。

### CRC 错误是什么？

CRC 用来检测数据传输过程中发生的错误。

发送端根据规定的位序列计算 CRC 并附在报文后面，接收端按照相同规则计算、校验。

假设：

```text
发送的数据：10110101
实际的数据：10100101
```

如果在传输中发生比特翻转，CRC 检查通常能够识别出来。

但 CRC 不能保证检测所有可能的错误组合，它属于错误检测而非纠错编码。

### 检测到错误之后怎么办？

CAN 会使用错误标志破坏错误帧的正常结束过程，使其他节点识别异常。

一般流程如下：

```text
节点 A 发送报文
       ↓
节点 B 检测 CRC 错误
       ↓
B 触发 CAN 错误处理
       ↓
当前报文无效
       ↓
节点 A 重新竞争总线
       ↓
按控制器配置和协议规则重传
```

和 TCP 类似，CAN 可以自动完成一定程度的错误恢复，但两者的协议模型、确认语义及可靠性保证并不相同。

## Bus-Off：CAN 最经典的故障处理问题

假设节点 A 的收发器损坏，不断发送错误数据。

如果它一直重传，就可能持续干扰其他正常节点。

CAN 使用**错误限制机制（Error Confinement）**解决这个问题。

### TEC 与 REC

每个 CAN 控制器维护两个核心错误计数器：

- `TEC`：Transmit Error Counter，发送错误计数器。
- `REC`：Receive Error Counter，接收错误计数器。

注意，错误计数不是简单的每次加 1。不同类型的错误、节点状态和协议条件会影响具体加减规则。

### 三种核心状态

Error Active

TEC、REC 均不超过 127

正常参与通信

Error Passive

TEC 或 REC ≥ 128

仍可通信，但错误标志行为受限制

Bus-Off

TEC ≥ 256

节点退出总线通信

这是便于理解的故障恶化路径，并非不可逆的单向状态机。错误减少后可以恢复到较正常的状态，Bus-Off 则需要满足专门的恢复条件。

Bus-Off 时：

- 节点停止正常参与 CAN 报文发送和接收。
- 不再向总线施加干扰。
- 由控制器及驱动按照恢复机制重新投入通信。

这种机制能够防止单个故障节点长期破坏整个系统。

### Linux 中如何判断 Bus-Off？

```bash
ip -details -statistics link show can0
```

关注：

```text
state ERROR-ACTIVE
state ERROR-PASSIVE
state BUS-OFF

bus-errors
error-warn
error-pass
bus-off
```

如果设备支持，可以设置自动重启：

```bash
sudo ip link set can0 type can restart-ms 100
```

这里代表 Bus-Off 后，驱动尝试在约 100 ms 后启动恢复；不代表总线故障已被修复，也不应理解为所有硬件必然在 100 ms 内恢复正常。

还可以手动请求重启：

```bash
sudo ip link set can0 type can restart
```

实际工程中，不能仅靠自动重启，还应该记录错误次数、判断故障原因，并在重要控制节点失联时让设备进入安全状态。

## 120Ω 终端电阻：为什么一定要接？

CAN 使用差分传输，但这并不代表它不受信号完整性问题影响。

长距离高速信号在线缆上传播时，如果线路阻抗不匹配，会产生反射。

反射可能使接收端看到：

- 信号振铃。
- 电压过冲。
- 错误的电平转换。
- CRC 错误甚至 Bus-Off。

### 正确的总线拓扑

典型高速 CAN 使用约 120Ω 特性阻抗的双绞线，因此通常在物理总线两端各放一个 120Ω 终端电阻。

它们相当于并联：

$$ R_{\mathrm{eq}}=120\parallel120=60\,\Omega $$

### 如何检测？

断电，并确保设备不带电后，使用万用表在 CAN_H 和 CAN_L 之间测量。

| 测得电阻   | 常见解释            |
| ------ | --------------- |
| 约 60Ω  | 常见正常配置，两端各 120Ω |
| 约 120Ω | 可能只接了一个终端       |
| 约 40Ω  | 可能多接了一个 120Ω    |
| 接近 0Ω  | 可能短路            |
| 非常大    | 可能缺少终端或线路断开     |

这些是经验判断，实际读数还受设备内部电路和连接拓扑影响。

另外，CAN 不适合随意采用长支线的星形拓扑。 尤其波特率较高时，支线反射会明显影响通信质量。

如果部署到工业现场，还应考虑共模电压范围、参考地、浪涌防护以及隔离 CAN 收发器。

## 位时序进阶：波特率、TQ、采样点和 SJW

CAN 没有独立时钟线，理解位时序有助于分析节点为何不能同步。

CAN 的每一位被划分成若干个时间量子（Time Quantum，TQ）。

例如波特率为 500 kbps：

$$ T_{\mathrm{bit}}=\frac{1}{500000}=2\ \mu s $$

假设配置每位包含 16 TQ：

$$ TQ=\frac{2\ \mu s}{16}=125\ ns $$

可以设计如下位时序：

| 时间段        | TQ 数量 |
| ---------- | ----- |
| Sync_Seg   | 1     |
| Prop_Seg   | 6     |
| Phase_Seg1 | 7     |
| Phase_Seg2 | 2     |
| 总计         | 16    |

采样点位于 Phase_Seg1 和 Phase_Seg2 的交界处：

$$ SamplePoint=\frac{1+6+7}{16}=87.5\% $$

也就是说，控制器在每个位起始后的 1.75 μs 处采样电平。

### 为什么需要 SJW？

假设节点 A 和 B 的时钟存在微小偏差。

当预期的电平跳变比本地时钟预计的时间晚，CAN 控制器可以通过延长 Phase_Seg1 校正；如果跳变提前，则可以通过缩短 Phase_Seg2 校正。

`SJW` 限制单次重同步允许调整的最大 TQ 数量。

因此，CAN 位时序的关键配置不仅是 `bitrate`，还包括 `sample-point`、各相位段和 `sjw`。

所有节点都配置为 500 kbps，仍然可能无法通信。

还要考虑采样点、时钟精度、线路传播延迟、终端匹配、收发器性能等因素。

## CAN 的实时性有什么限制？

CAN 采用基于优先级的非破坏性仲裁，但有两个容易忽略的问题。

第一：CAN 帧一旦开始正常发送，高优先级报文不能直接中断这帧。

例如：

```text
节点 A：低优先级 ID = 0x600，正在发送
节点 B：高优先级 ID = 0x100，此时需要发送

结果：
B 等待 A 的当前帧结束
       ↓
等待总线重新空闲
       ↓
B 参与下一轮仲裁
```

CAN 仲裁发生在总线访问竞争阶段，而不是让高优先级报文任意抢占已经开始发送的报文。

第二：持续的大量高优先级报文，可能让低优先级报文长期等待。

所以设计实时控制系统时，要分析总线负载、报文周期、优先级、最坏阻塞时间和重传影响。

例如，经典 CAN 标准帧、8 字节数据，不考虑位填充，其帧及帧间最小间隔约为 111 bit。

在 500 kbps 下：

$$ T\approx\frac{111}{500000}=222\ \mu s $$

这只是理论传输时间，不包含位填充、仲裁等待、重传以及 Linux 任务调度时间。

如果报文是每 10 ms 发送一次：

$$ Load=\frac{222\ \mu s}{10000\ \mu s}\approx2.22\% $$

有多个周期报文时，可以估算总线负载：

$$ U\approx\sum_i\frac{C_i}{T_i} $$

其中 $C_i$ 是报文占用总线的时间，$T_i$ 是发送周期。

优先级仲裁决定谁先获得总线，无法单独保证每条消息的响应时间。

## 经典 CAN 和 CAN FD 的区别

| 对比      | 经典 CAN               | CAN FD             |
| ------- | -------------------- | ------------------ |
| 标准帧 ID  | 11 位                 | 11 位               |
| 扩展帧 ID  | 29 位                 | 29 位               |
| 单帧最大数据量 | 8 字节                 | 64 字节              |
| 速率      | 传统高速 CAN 通常最高 1 Mbps | 数据阶段可使用更高速率        |
| 仲裁      | 显性/隐性位仲裁             | 保留相同基本仲裁机制         |
| 速率切换    | 不支持                  | BRS 可启用            |
| CRC     | 经典 CAN CRC-15        | CAN FD 使用增强 CRC 机制 |

CAN FD 的一个关键设计是：

```text
SOF / 仲裁阶段：500 kbps
          ↓
   BRS 进行速率切换
          ↓
数据阶段：2 Mbps
          ↓
切回仲裁阶段速率
          ↓
ACK / EOF
```

只有启用 BRS 的报文才会执行相应的高速数据阶段切换。

这样既保留多节点仲裁机制，又提升有效载荷传输效率。

需要注意，经典 CAN 节点通常不能直接兼容 CAN FD 帧，混合网络必须考虑所有节点的控制器能力。

### CAN FD 的 DLC 与 Linux 长度字段

线上 DLC 是 4 位编码：0–8 对应 0–8 字节；9–15 分别表示 12、16、20、24、32、48、64 字节。例如 DLC=15 表示 64 字节，并不是 15 字节。DLC 编码与 Linux API 的有效载荷字节数要分开。

SocketCAN 的 `can_frame` 处理经典帧，`canfd_frame.len` 表示实际数据字节数。接收 FD 时需先通过 `setsockopt(SOL_CAN_RAW, CAN_RAW_FD_FRAMES, ...)` 启用 FD 支持，并根据 `read()` 返回的 `CAN_MTU` 或 `CANFD_MTU` 区分帧类型；不能只看载荷首字节猜格式。`CANFD_BRS` 表示该 FD 帧请求 / 使用速率切换，配置了 FD 接口不等于每一帧都启用 BRS。[Linux 6.6 CAN FD 支持](https://docs.kernel.org/6.6/networking/can.html#can-fd-controller-area-network-with-flexible-data-rate)

下面的最小程序只发送和接收经典标准数据帧，不是 FD 例程。扩展到 FD 时要同时处理结构体、接口 MTU、socket 选项与控制器 / 收发器能力。

### RK3588 的硬件与驱动能力要分开核对

芯片集成了几个控制器、板卡实际引出了几路信号、当前 BSP 注册了几个网络接口，需要分别核对。

落地时核对原理图是否引出引脚并安装收发器、设备树节点和 pinctrl、当前内核的控制器驱动，以及该驱动对 CAN FD、BRS 和错误恢复的支持。用 `ip -details link show can0` 查看实际配置，再按控制器驱动与板卡资料验证，不能从示例参数推断板卡性能。

## RK3588 上如何实际使用 CAN？

Linux 提供了 SocketCAN，使 CAN 设备能够像网络接口一样管理，并通过 Socket API 访问。常见入口是 `can0` 网络接口，通常没有 `/dev/can0`。设备树描述本机控制器与资源，不像 I2C 那样为每一个远端 CAN 节点建立本机子设备；远端节点与报文语义由网络和应用协议管理。

应用调用路径可以理解为：

```text
C++ 应用程序
      ↓
socket(PF_CAN, SOCK_RAW, CAN_RAW)
      ↓
Linux SocketCAN
      ↓
CAN 网络设备驱动
      ↓
CAN 控制器
      ↓
CAN 收发器
      ↓
CAN_H / CAN_L
```

### 首先检查板卡有没有 CAN 接口

```bash
ip -details link show
```

检查是否有 `can0`、`can1` 等。

也可以查看内核日志：

```bash
dmesg | grep -Ei 'can|rockchip'
```

注意：如果没有 `can0`，不一定是芯片不支持，也可能是设备树、驱动或板级配置尚未完成。

### 配置真实 CAN 接口

在确认硬件接口、收发器和总线正确连接之后：

```bash
sudo ip link set can0 down

sudo ip link set can0 type can bitrate 500000

sudo ip link set can0 up
```

查看状态：

```bash
ip -details -statistics link show can0
```

正常可能出现：

```text
can state ERROR-ACTIVE
bitrate 500000
sample_point 0.875
```

Linux 内核文档对 SocketCAN 的接口配置、位时序和错误状态都有说明。

### 没有 CAN 硬件也能先学：vcan

`vcan` 是 Linux 的虚拟 CAN 网络接口，不需要真实收发器，非常适合学习 C++ SocketCAN API。

```bash
sudo modprobe vcan
sudo ip link add dev vcan0 type vcan
sudo ip link set vcan0 up
```

安装 `can-utils` 后，打开两个终端：

终端 A：接收数据

```bash
candump vcan0
```

终端 B：发送数据

```bash
cansend vcan0 123#1122334455667788
```

终端 A 的预期输出

```text
vcan0  123   [8]  11 22 33 44 55 66 77 88
```

其中：

- `123`：十六进制 CAN ID。
- `[8]`：8 字节有效载荷。
- 后面的十六进制数字：实际传输的应用数据。

注意，`vcan` 验证的是 SocketCAN 软件收发流程，不能用来验证真实物理层仲裁、ACK、终端电阻或信号时序。

### C++17 如何发送 CAN 帧？

下面是完整的 Linux C++17 最小 SocketCAN 发送程序 `can_send.cpp`，固定向 `vcan0` 发送标准帧；先创建并启用接口。

<!-- example: can-send / platform: linux-cpp17 / kind: full-program -->

```cpp
#include <iostream>
#include <cstring>
#include <unistd.h>
#include <sys/socket.h>
#include <sys/ioctl.h>
#include <net/if.h>
#include <linux/can.h>
#include <linux/can/raw.h>

int main() {
    int fd = socket(PF_CAN, SOCK_RAW, CAN_RAW);
    if (fd < 0) {
        perror("socket");
        return 1;
    }

    struct ifreq ifr{};
    std::strncpy(ifr.ifr_name, "vcan0", IFNAMSIZ - 1);

    if (ioctl(fd, SIOCGIFINDEX, &ifr) < 0) {
        perror("ioctl");
        close(fd);
        return 1;
    }

    sockaddr_can addr{};
    addr.can_family = AF_CAN;
    addr.can_ifindex = ifr.ifr_ifindex;

    if (bind(fd, reinterpret_cast<sockaddr*>(&addr),
             sizeof(addr)) < 0) {
        perror("bind");
        close(fd);
        return 1;
    }

    can_frame frame{};
    frame.can_id = 0x123;
    frame.can_dlc = 2;
    frame.data[0] = 0xAB;
    frame.data[1] = 0xCD;

    ssize_t n = write(fd, &frame, sizeof(frame));
    if (n != sizeof(frame)) {
        perror("write");
    } else {
        std::cout << "CAN frame queued\n";
    }

    close(fd);
    return n == sizeof(frame) ? 0 : 1;
}

```

编译：

```bash
g++ -std=c++17 can_send.cpp -o can_send
./can_send
```

该示例适合 `vcan0` 软件验证。

对于真实 CAN，总线传输完成、CAN ACK 成功和应用层指令执行成功是不同概念。一次 `write()` 成功不能证明远端设备完成了业务操作。

后续还可以研究 SocketCAN 的 `CAN_RAW_FILTER` 接收过滤、`CAN_RAW_ERR_FILTER` 错误通知、非阻塞 IO、`poll/epoll` 等。

## C++17：带过滤和有限等待的接收闭环

下面是完整 Linux 程序 `can_receive.cpp`。前提是接口已经启用；只接收标准数据帧 `0x123`，最多等 3 秒，适合与上面的 `can_send.cpp` 配对。`CAN_RAW_FILTER` 同时约束扩展帧 / RTR 标志，避免把具有相同低 11 位的其他格式当成目标帧。

<!-- example: can-receive / platform: linux-cpp17 / kind: full-program -->

```cpp
#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <poll.h>
#include <unistd.h>
#include <sys/socket.h>
#include <net/if.h>
#include <linux/can.h>
#include <linux/can/raw.h>

int main(int argc, char** argv) {
    if (argc != 2) {
        std::fprintf(stderr, "usage: %s vcan0|can0\n", argv[0]);
        return 1;
    }
    const int fd = socket(PF_CAN, SOCK_RAW | SOCK_CLOEXEC | SOCK_NONBLOCK, CAN_RAW);
    if (fd < 0) { std::perror("socket"); return 1; }
    const auto fail = [fd](const char* operation) {
        std::perror(operation);
        close(fd);
        return 1;
    };
    const unsigned index = if_nametoindex(argv[1]);
    if (index == 0) return fail("if_nametoindex");
    can_filter filter{};
    filter.can_id = 0x123;
    filter.can_mask = CAN_SFF_MASK | CAN_EFF_FLAG | CAN_RTR_FLAG;
    if (setsockopt(fd, SOL_CAN_RAW, CAN_RAW_FILTER, &filter, sizeof(filter)) < 0)
        return fail("CAN_RAW_FILTER");
    sockaddr_can address{};
    address.can_family = AF_CAN;
    address.can_ifindex = static_cast<int>(index);
    if (bind(fd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) < 0)
        return fail("bind");
    using Clock = std::chrono::steady_clock;
    const auto deadline = Clock::now() + std::chrono::seconds(3);
    for (;;) {
        const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - Clock::now()).count();
        if (remaining <= 0) {
            std::fprintf(stderr, "receive timeout\n");
            close(fd);
            return 2;
        }
        pollfd ready{fd, POLLIN, 0};
        const int wait_ms = static_cast<int>(std::max(1LL, static_cast<long long>(remaining)));
        const int result = poll(&ready, 1, wait_ms);
        if (result < 0 && errno == EINTR) continue;
        if (result < 0) return fail("poll");
        if (result == 0) continue;
        if (ready.revents & (POLLERR | POLLHUP | POLLNVAL)) {
            std::fprintf(stderr, "CAN interface unavailable\n");
            close(fd);
            return 1;
        }
        if (!(ready.revents & POLLIN)) continue;
        can_frame frame{};
        const ssize_t size = read(fd, &frame, sizeof(frame));
        if (size < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (size < 0) return fail("read");
        if (size != CAN_MTU || frame.len > CAN_MAX_DLEN) {
            std::fprintf(stderr, "unexpected classic CAN frame\n");
            close(fd);
            return 1;
        }
        std::printf("ID=%03X len=%u data=", static_cast<unsigned>(frame.can_id & CAN_SFF_MASK),
                    static_cast<unsigned>(frame.len));
        for (unsigned i = 0; i < frame.len; ++i)
            std::printf("%s%02X", i == 0 ? "" : " ", static_cast<unsigned>(frame.data[i]));
        std::putchar('\n');
        close(fd);
        return 0;
    }
}
```

```bash
g++ -std=c++17 -Wall -Wextra -Werror can_send.cpp -o can_send
g++ -std=c++17 -Wall -Wextra -Werror can_receive.cpp -o can_receive
# 终端 A，先启动：
./can_receive vcan0
# 终端 B，在 3 秒内运行：
./can_send
```

预期发送端显示 `CAN frame queued`，接收端显示 `ID=123 len=2 data=AB CD`；不发送则在截止时间后返回退出码 2。可以改用 `cansend vcan0 124#ABCD` 验证过滤，不应把 `0x124` 当成目标帧。

本地回环让同一主机的其他 SocketCAN socket 能看到发送帧；同一个发送 socket 默认不会再收到自己的帧，`CAN_RAW_RECV_OWN_MSGS` 控制这件事。错误帧需按需设置 `CAN_RAW_ERR_FILTER`，不会自动等同于业务响应。[Linux 6.6 RAW socket 选项](https://docs.kernel.org/6.6/networking/can.html#raw-protocol-sockets-with-can-proto-can-raw)

本例未实现 FD、多帧业务协议、错误帧处理或掉线重连；本文未实际创建 vcan 或运行目标板 SocketCAN。若当前机器是 macOS，只能提取检查普通 C++ 逻辑，Linux CAN 头文件、接口和网络配置需要 Linux 环境。

## CAN 故障应该怎样排查？

建议你按层排查，而不是先怀疑应用程序。

| 故障现象           | 优先排查                  |
| -------------- | --------------------- |
| 没有 can0        | 设备树、引脚复用、驱动加载         |
| can0 存在但无法发送   | 收发器、接线、ACK、波特率        |
| 一直 ACK Error   | 是否存在正常工作的其他接收节点       |
| CRC Error 频繁   | 干扰、线缆、终端匹配、位时序        |
| Bus-Off        | 错误计数、物理线路、控制器状态       |
| 低优先级帧延迟大       | 总线负载、优先级配置、重传         |
| C++ 程序丢帧       | Socket 缓冲、接收线程调度、队列积压 |
| CAN FD BRS 不稳定 | 控制器支持、驱动、数据阶段位时序、收发器  |

对于 RK3588，我会特别建议你做一个实验：

使用 `vcan0`，一个线程以固定周期发送报文，另一个线程读取并记录接收时间戳。然后分别增加 CPU 负载、发送频率及接收队列积压程度。

你能够由此区分：

- CAN 总线带宽限制。
- 内核收发缓冲限制。
- Linux 线程调度延迟。
- 应用程序处理速度不足。

这些结论以后同样能应用到你做的 RK3588 多路相机采集、有界队列和异步推理服务中。

## 实验与验证边界

用 vcan 验证收发、过滤和截止时间，再用两个真实节点验证 ACK、终端与错误状态。真实 CAN 测试记录 `ip -details -statistics link show can0`，并结合总线波形判断重传、仲裁和错误恢复。短线能通信不代表较高负载或现场长线已验收；本文未完成这些硬件实验。

## 自测与学习顺序

| 题目                      | 关键回答点                          |
| ----------------------- | ------------------------------ |
| 1. CAN 如何实现多节点仲裁？       | 显性/隐性、逐位比较、低 ID 高优先级           |
| 2. CAN 没有时钟线如何同步？       | SOF、TQ、采样点、SJW、重同步             |
| 3. CAN 为什么需要两个 120Ω 电阻？ | 特性阻抗匹配、反射、线型拓扑                 |
| 4. CAN 发送成功但设备不执行怎么办？   | ACK 不是业务确认，检查应用协议和反馈           |
| 5. Bus-Off 是怎么产生的？      | TEC/REC、错误限制、恢复机制              |
| 6. 为什么高优先级报文仍会延迟？       | 无法抢占已发送帧、总线负载、错误重传             |
| 7. CAN FD 为什么速度更快？      | 64 字节、BRS、独立数据阶段位速率            |
| 8. Linux 如何接入 CAN？      | 设备树、驱动、收发器、SocketCAN、can-utils |

### 建议的学习顺序

面向嵌入式 Linux 和 C++ 开发，优先掌握三个层次：

第一层：协议基础。 帧格式、仲裁、同步、ACK、CRC、Bus-Off 和终端电阻。需要能够不依靠资料讲清楚。

第二层：系统开发。 用 SocketCAN 实现发送、接收、过滤、超时、错误状态监测和异常恢复，能够完成一个稳定的 C++ CAN 通信模块。

第三层：工程优化。 分析多线程接收、报文队列、总线负载、优先级调度和故障恢复时间。如果岗位不是专门的 CAN 驱动工程师，暂时不需要深入研究所有控制器寄存器和 CANopen 协议对象字典。

最重要的工程认识是：CAN 提供的是底层可靠的广播通信与总线访问协调机制，而设备是否执行指令、超时如何重试、异常时如何保证安全，都需要在应用层继续设计。

## 参考

- [Linux 6.6 SocketCAN](https://docs.kernel.org/6.6/networking/can.html)：经典帧 / FD 帧、过滤、回环、错误通知与设备管理。
- [TI CAN 入门 SLOA101B](https://www.ti.com/lit/an/sloa101b/sloa101b.pdf)：经典 CAN 分层、仲裁、电气与错误限制。
- 当前板卡的可用控制器、收发器与引脚以对应原理图、BSP 设备树和实际驱动为准。

[返回 RK3588 学习导航](/notes/rk3588/)
