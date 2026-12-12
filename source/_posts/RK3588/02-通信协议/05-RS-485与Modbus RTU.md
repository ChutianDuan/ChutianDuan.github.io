---
title: "RS-485 与 Modbus RTU"
date: 2026-10-23 15:57:54
updated: 2026-10-23 15:57:54
categories:
  - "学习"
  - "RK3588"
  - "02-通信协议"
permalink: /notes/rk3588/02-通信协议/05-rs-485与modbus-rtu/
series: "RK3588"
series_order: 8
---

以 UART + 两线半双工 RS-485 + Modbus RTU 为主线。RS-485 规定电气特性，上层仍需定义地址、帧、访问规则和执行结果；本篇给出完整读取程序及其适用限制。

## 学习重点

| 知识点 | 重要程度 | 工程问题 |
| --- | --- | --- |
| 1. UART、RS-232、RS-485、Modbus 分层 | 必须 | 接上 A/B 为什么不一定能读到设备数据？ |
| 2. UART 字符格式与采样 | 必须 | 9600、8E1 分别代表什么？没有时钟线如何接收？ |
| 3. 差分收发器与共模 | 必须 | 差分为什么抗干扰？还需不需要参考地？ |
| 4. 半双工与 DE/RE | 必须 | 为什么首字节、最后一个字节容易丢？ |
| 5. 总线拓扑、终端和偏置 | 必须 | 两端 120Ω 与空闲偏置有什么区别？ |
| 6. 多节点访问与冲突 | 必须 | RS-485 有 CAN 那样的仲裁吗？ |
| 7. Modbus RTU 的地址、功能码与 CRC | 必须 | 地址、寄存器、字节序分别怎么解释？ |
| 8. 帧间隔、超时与重试 | 重要 | 为什么一次 read 不一定是一整帧？ |
| 9. Linux termios 与 RS-485 ioctl | 必须 | 怎样配置方向？驱动一定支持吗？ |
| 10. 工程排错与状态确认 | 必须 | write 成功、CRC 正确和电机动作成功一样吗？ |

本章以常见 **UART + 两线半双工 RS-485 + Modbus RTU** 为主线；RS-485 也能承载其他协议，并不自带 Modbus 功能。[TI RS-485 设计指南](https://www.ti.com/lit/an/slla272d/slla272d.pdf)

## 硬件架构：UART 控制器和 RS-485 收发器不是一回事

```text
C++ 应用 / Modbus 协议处理
            ↓
Linux tty / UART 驱动
            ↓
RK3588 UART 控制器：TX、RX、可选 RTS
            ↓
RS-485 收发器：DI、RO、DE、/RE
            ↓
A / B 差分线与适当的参考连接
            ↓
另一个节点的收发器 → UART → 应用协议
```

UART 负责把字节变成带起始位、停止位的串行字符；收发器负责单端逻辑信号和差分线路之间的转换。常见半双工收发器引脚：

| 引脚 | 作用 |
| --- | --- |
| DI | 驱动器输入，通常接 UART TX |
| RO | 接收器输出，通常接 UART RX |
| DE | 驱动器使能，常见为高有效，决定是否驱动总线 |
| `/RE` | 接收器使能，常见为低有效；可与 DE 联动，也可独立控制 |
| A/B | 差分总线接口，不是 UART TX/RX |

有效电平和逻辑电压以实际芯片及板上反相电路为准。SoC 的 UART 引脚不能直接连接 RS-485 A/B。

RS-232 也不是“换个插头的 TTL 串口”。它有不同的电气电平和极性要求，需要合适的 RS-232 收发器；不能把带 RS-232 电平的信号直接送入 SoC UART。判断接口时看原理图和接口说明，不只看 DB9、接线端子或“串口”字样。

## 串口字符层与电气层分开配置

UART 每字符按起始位、数据位、校验位、停止位组织；双方不仅要匹配波特率，还要匹配完整字符格式。位序、8N1/8E1、raw 模式与字节流拆包统一见[UART、RS-232 与串口编程](/notes/rk3588/02-通信协议/04-uart-rs-232与串口编程/)。本篇继续关注差分线路、方向切换和 Modbus 的完整帧。

## 差分传输、A/B 标记与参考地

接收器关心两根线之间的电压差，而不是只看某一根线相对本地地的高低。干扰若近似同样叠加到两根线上，差分值受到的影响较小；双绞线有助于让两线受到相似耦合。

但有三个条件不能省略：

1. **共模范围有限。**两线相对接收器参考地的电位仍需落在器件允许范围内；差分不是无限抗地电位差。
2. **A/B 名字不能代替极性确认。**不同模块的 A/B、D+/D− 标法可能不一致，应对照两端数据手册的逻辑真值表和接口定义。不能把“某根线永远为正”写成通用规律。
3. **参考连接、屏蔽和保护接地是不同设计项。**非隔离链路通常需要受控的信号参考路径；长距离、不同供电区域或较大地电位差时应采用合适的隔离与防护方案，不能只把所有地无条件硬短接，也不能认为只接 A/B 永远足够。

可先在短线、同一受控供电环境下确认逻辑，再检查现场共模、电缆与浪涌防护。绝对最大额定值不是正常通信允许范围。

## 半双工与方向切换：write 返回后能立刻关 DE 吗？

两线半双工共用一对差分线，正常设计中同一时刻由一个节点驱动，其他节点接收。四线方案使用两个差分线对，可构成不同方向同时工作的链路，但共享某个发送线对的节点仍需协调访问。

典型半双工发送过程：

```text
确认总线空闲 → 使能发送驱动
      ↓
等待必要的收发器使能时间
      ↓
UART 发送完整字符序列
      ↓
最后一个字符的停止位已离开移位寄存器
      ↓
按硬件要求释放驱动，允许对端应答
```

`write()` 返回通常只说明数据交给了内核/驱动。软件队列空、UART FIFO 空和最后停止位发完也不是同一个时刻。若关闭 DE 过早，末尾字节或 CRC 会截断；过晚则可能压住对方应答。

`tcdrain()` 用来等待驱动定义的输出发送完成，但 USB 转换器内部缓存、驱动报告和外部换向延迟仍应结合硬件确认。优先使用 UART 硬件、内核驱动或已验证的转换器自动换向；用户态 GPIO 翻转会受到 Linux 调度影响，不能把固定 sleep 当作所有波特率下的可靠换向机制。

方向脚极性写反会使节点空闲时持续驱动总线。若接收器在发送时仍开着，还可能收到自己的回显；回显不等于远端应答。

## 终端电阻、偏置和节点数

典型长线拓扑是主干总线、短支线，而不是随意拉成长支线星形。终端电阻跨接差分线，匹配线缆特性阻抗，常见为主干物理两端各约 120Ω；并不是每个节点都各装一个。

| 电路 | 主要目的 | 常见误解 |
| --- | --- | --- |
| 终端匹配 | 抑制线路反射 | “节点越多，120Ω 应该越多” |
| 空闲偏置 | 没有驱动器工作时建立可判定的总线状态 | “两个终端已经能把空闲拉高” |
| 接收器 failsafe | 在规定的开路/短路/空闲条件下给出确定输出 | “有 failsafe 就不必考虑噪声裕量” |
| 隔离与防护 | 处理地电位差和指定的瞬态环境 | “差分就天然隔离” |

在两端确有 120Ω 且其他电路影响较小时，断电后 A/B 间可能测到约 60Ω；偏置和内部电路会影响读数，不能只凭阻值判定整条链路正确。是否可在很短、低速的特定链路省略终端，要结合信号边沿与传播时间验证，不应推广到现场长线。[TI 终端匹配说明](https://www.ti.com/document-viewer/lit/html/ssztb23)

偏置应按接收器阈值、内置 failsafe、终端和所有负载统一计算、布置，不是每个节点随意加一组强上拉/下拉。传统“32”指驱动负载预算中的 **32 unit loads**，不等于所有 RS-485 网络只能接 32 个节点。低单位负载收发器可以容纳更多节点，但偏置、电容、拓扑和协议地址空间仍会限制实际数量。[TI unit load 说明](https://www.ti.com/document-viewer/lit/html/ssztbj6)

距离与速率存在取舍。“最远约 1200 m”和“高速约 10 Mbps”不能组合成“1200 m 上保证 10 Mbps”；最终要按收发器、电缆、端接、负载和现场环境确认。

## 多节点访问：RS-485 没有 CAN 式仲裁与 ACK

RS-485 电气层不统一提供设备地址、报文格式、CRC、仲裁或重传。若两个推挽差分驱动器同时发送不同电平，会发生争用，不能像 CAN 那样通过逐位比较自然选出获胜报文。

应用可使用单主轮询、令牌或其他访问规则。常见 Modbus RTU 采用一个主站逐个请求从站，从站只在符合协议的请求后应答；不是所有节点一有数据就主动上报。

```text
主站 → 请求从站 1 → 等待响应或超时
     → 请求从站 2 → 等待响应或超时
     → ...
```

同一串行总线上的在途事务应统一调度。给每个从站各开一个线程并同时 write，同样会破坏访问规则；仅保证“每次 write 的字节连续”还不够，要协调完整的请求—响应周期。

即使 UART 字符全部无校验错误，也只能说明字符层未报告相应错误。业务成功仍需有效地址、功能码、长度、CRC、响应状态与执行反馈。

## Modbus RTU：设备地址、寄存器地址与字节序

Modbus RTU 为这里选用的上层示例。其具体字段和功能码见 [Modbus 应用协议规范](https://www.modbus.org/file/secure/modbusprotocolspecification.pdf)；RS-485 上还可以跑厂商私有协议，不能将下列规则套到所有 RS-485 设备。

| RTU 字段 | 含义 |
| --- | --- |
| 从站地址，1 字节 | 通常单播地址 1～247；0 用于广播写请求，不应等待广播响应 |
| 功能码，1 字节 | 例如 0x03 读保持寄存器；0x06 写单寄存器 |
| 数据 | 随功能变化，可能包括起始寄存器、数量、字节数或寄存器值 |
| CRC，2 字节 | RTU 报文校验，在线路上低字节先发 |

读取从站 1、从协议地址 0x0000 起的两个保持寄存器，请求为：

```text
01 03 00 00 00 02 C4 0B
│  │  └─┬─┘ └─┬─┘ └─┬─┘
│  │  起始地址  数量2   CRC低、高
│  └─ 功能码：读保持寄存器
└─ 从站地址1
```

若返回两个值 100、200，可用下列响应说明字段：

```text
01 03 04 00 64 00 C8 CRC_LO CRC_HI
      │ └─┬─┘ └─┬─┘
    数据4字节 100  200
```

一个 16 位寄存器在报文中高字节在前，但 CRC 低字节在前。若设备把 32 位浮点数放在两个寄存器里，跨寄存器的字序、量纲和缩放仍要查其寄存器表。

文档中的 `40001` 可能是“保持寄存器第一个”的显示编号，对应协议地址 0，也有厂商直接给十六进制地址；不能把 40001 原样填入所有读请求。从站地址和寄存器地址同样不能混用。

异常响应的功能码为请求功能码加上最高位标记，例如 0x03 对应 0x83，再返回异常码。有效异常响应表示对端返回了协议级错误，不等于超时或 CRC 错误，也不等于业务执行成功。

## CRC、静默间隔与超时：怎样确定一帧结束？

RTU CRC 初值为 `0xFFFF`，常见逐位实现使用反射多项式 `0xA001`，对地址、功能码和数据计算，CRC 本身不纳入同一次生成。CRC 能检错，不能自动修复数据，也不能确认执行结果。

### 字符间隔和帧间隔

RTU 用静默间隔区分报文。较低速率下要考虑 t1.5 字符间约束与至少 t3.5 的帧间静默；高于 19200 bit/s 时，规范建议采用固定的 750 µs 和 1.750 ms。具体要求以 [Modbus 串行链路 V1.02](https://www.modbus.org/file/secure/modbusoverserial.pdf) 为准。

在 9600 bit/s、8E1 下：

```text
每字符 11 bit
Tchar = 11 / 9600 ≈ 1.146 ms
t3.5 ≈ 4.010 ms
```

8N1 是很多设备的实际配置，但标准 RTU 的无校验配置使用两停止位来维持字符位数；对接设备时要核对其明确配置，不能把所有“串口默认 8N1”直接当作标准 RTU 设定。

### 一次 read 不等于一帧

内核串口缓冲或 USB 转换器可能合并、拆分字节。应维护接收缓冲，结合协议长度、CRC、异常响应与超时组成状态机。

单靠 Linux 用户态两次 read 的时间差，很难证明线上是否出现了微秒级字符间隔；USB 缓存和线程调度都会改变到达应用的时刻。严格时序应结合硬件/驱动能力与线上的测量验证，而不是把调度停顿当成线路静默。

### 超时要区分三种等待

| 等待 | 例子 | 处理关注点 |
| --- | --- | --- |
| 输出完成、方向释放 | 请求末尾仍在发送 | UART 移位完成与 DE 时序 |
| 对端处理、首字节响应 | 仪表完成一次内部操作 | 器件允许的响应时间 |
| 完整响应和下一帧间隔 | 收到头部，但正文没齐 | 报文长度、接收截止时间与 RTU 时序 |

请求超时后，对端可能已经执行，只是响应丢了。读状态通常更易安全重试；“执行一次动作”类写操作要考虑命令幂等性、业务序号或状态回读。迟到响应也可能被误认作下一次同功能请求的响应；RTU 没有 Modbus TCP 那样的事务 ID，不能只清一次缓冲就宣称解决了所有旧响应问题。

## RK3588 / Linux 串口与 RS-485 配置

先核对原理图中的 UART、收发器、DE/RE 连线、RTS 是否经过反相，以及设备树的 pinctrl 和 UART 节点。不要把调试控制台、登录终端或其他服务正在使用的串口当作业务串口。

只读检查示例：

```bash
ls /sys/class/tty
# ttyS4 仅作示例，实际设备号以板卡为准。
readlink -f /sys/class/tty/ttyS4/device
stty -F /dev/ttyS4 -a
fuser /dev/ttyS4
```

`stty` 主要查看/配置字符格式，不统一控制外部 DE，也不能证明 A/B 波形正常。Linux RS-485 常用接口是：

| 接口/字段 | 作用 |
| --- | --- |
| termios | 速率、数据位、校验、停止位、流控和读取行为 |
| `TIOCSRS485` | 请求驱动启用其支持的 RS-485 模式 |
| `TIOCGRS485` | 读取实际配置，检查不支持的标志是否被过滤 |
| `SER_RS485_ENABLED` | 启用 RS-485 模式 |
| `SER_RS485_RTS_ON_SEND` | 发送时 RTS 的逻辑电平，不等于固定高有效 DE |
| `SER_RS485_RTS_AFTER_SEND` | 发送结束后的 RTS 逻辑电平 |
| `delay_rts_before_send/after_send` | 标准接口中为毫秒；支持范围及落实方式由驱动决定 |

驱动会根据支持能力清理参数，ioctl 成功不等于所有位都按原值生效。应回读并结合外部换向电路检查；不支持接口时可能返回 `ENOTTY` 等错误。USB 自动换向转换器又可能不依赖这个 ioctl，不能因为不支持 ioctl 就一律判定硬件无法做 RS-485。[Linux 6.6 RS-485 接口](https://docs.kernel.org/6.6/driver-api/serial/serial-rs485.html)

## C++17：读一次 Modbus RTU 保持寄存器

下面示例固定使用 **9600、8E1、从站 1、起始地址 0、数量 2**。仅适用于寄存器表确实允许这次读取的设备。保存为 `rs485_read.cpp`。

- `kernel` 模式要求驱动支持 RS-485 ioctl，且板上设计为发送时 RTS 高、发送后低。
- `auto` 模式仅用于已确认能自动换向的转换器，不通过该 ioctl 驱动方向。
- 示例假设没有本地回显、总线已空闲、没有旧请求或迟到响应。它覆盖字符配置、方向配置回读、短写处理、分段接收、响应长度与 CRC 校验，不是完整 Modbus 主站栈。

<!-- example: rs485-modbus-read / platform: linux-cpp17 / kind: full-program -->

```cpp
#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include <fcntl.h>
#include <poll.h>
#include <termios.h>
#include <unistd.h>
#include <sys/ioctl.h>
#include <linux/serial.h>

using Clock = std::chrono::steady_clock;

void check_system(int result, const char* operation) {
    if (result < 0)
        throw std::runtime_error(std::string(operation) + ": " + std::strerror(errno));
}

struct Port {
    int fd;
    explicit Port(const char* path)
        : fd(open(path, O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC)) {
        check_system(fd, "open");
    }
    ~Port() { close(fd); }
    Port(const Port&) = delete;
    Port& operator=(const Port&) = delete;
};

void wait_ready(int fd, short events, Clock::time_point deadline) {
    for (;;) {
        const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - Clock::now()).count();
        if (remaining <= 0) throw std::runtime_error("transaction timeout");
        pollfd p{fd, events, 0};
        const int result = poll(&p, 1, static_cast<int>(std::max(1LL, static_cast<long long>(remaining))));
        if (result < 0 && errno == EINTR) continue;
        check_system(result, "poll");
        if (p.revents & (POLLERR | POLLHUP | POLLNVAL))
            throw std::runtime_error("serial port disconnected or failed");
        if (result > 0 && (p.revents & events)) return;
    }
}

std::uint16_t crc16(const std::uint8_t* bytes, std::size_t count) {
    std::uint16_t crc = 0xffff;
    for (std::size_t i = 0; i < count; ++i) {
        crc ^= bytes[i];
        for (int bit = 0; bit < 8; ++bit)
            crc = (crc & 1) ? static_cast<std::uint16_t>((crc >> 1) ^ 0xa001)
                            : static_cast<std::uint16_t>(crc >> 1);
    }
    return crc;
}

int main(int argc, char** argv) {
    if (argc != 3 || (std::strcmp(argv[2], "kernel") != 0 &&
                      std::strcmp(argv[2], "auto") != 0)) {
        std::fprintf(stderr, "usage: %s /dev/ttyXXX kernel|auto\n", argv[0]);
        return 1;
    }
    try {
        Port port(argv[1]);
        termios config{};
        check_system(tcgetattr(port.fd, &config), "tcgetattr");
        cfmakeraw(&config);
        config.c_cflag &= ~(CSIZE | PARODD | CSTOPB | CRTSCTS);
        config.c_cflag |= CS8 | PARENB | CLOCAL | CREAD;
        config.c_iflag |= INPCK;
        config.c_cc[VMIN] = 0;
        config.c_cc[VTIME] = 0;
        check_system(cfsetispeed(&config, B9600), "cfsetispeed");
        check_system(cfsetospeed(&config, B9600), "cfsetospeed");
        check_system(tcsetattr(port.fd, TCSANOW, &config), "tcsetattr");

        if (std::strcmp(argv[2], "kernel") == 0) {
            serial_rs485 requested{};
            requested.flags = SER_RS485_ENABLED | SER_RS485_RTS_ON_SEND;
            check_system(ioctl(port.fd, TIOCSRS485, &requested), "TIOCSRS485");
            serial_rs485 actual{};
            check_system(ioctl(port.fd, TIOCGRS485, &actual), "TIOCGRS485");
            const auto mask = SER_RS485_ENABLED | SER_RS485_RTS_ON_SEND |
                              SER_RS485_RTS_AFTER_SEND;
            const auto expected = SER_RS485_ENABLED | SER_RS485_RTS_ON_SEND;
            if ((actual.flags & mask) != expected)
                throw std::runtime_error("driver did not accept required direction polarity");
        }

        // 仅在此前无未决事务且总线空闲的前提下，丢弃启动前的残留输入。
        check_system(tcflush(port.fd, TCIFLUSH), "tcflush");
        std::this_thread::sleep_for(std::chrono::milliseconds(5)); // 9600/8E1 初始帧间隔
        std::uint8_t request[8]{1, 3, 0, 0, 0, 2, 0, 0};
        const auto crc = crc16(request, 6);
        request[6] = static_cast<std::uint8_t>(crc);
        request[7] = static_cast<std::uint8_t>(crc >> 8);
        std::size_t sent = 0;
        const auto send_deadline = Clock::now() + std::chrono::seconds(1);
        while (sent < sizeof(request)) {
            wait_ready(port.fd, POLLOUT, send_deadline);
            const ssize_t n = write(port.fd, request + sent, sizeof(request) - sent);
            if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            check_system(static_cast<int>(n), "write");
            if (n == 0) throw std::runtime_error("zero-byte write");
            sent += static_cast<std::size_t>(n);
        }
        // tcdrain 的等待依赖驱动；上面的 write 截止时间不限制这个调用。
        while (tcdrain(port.fd) < 0) {
            if (errno != EINTR) check_system(-1, "tcdrain");
        }

        std::vector<std::uint8_t> response;
        const auto receive_deadline = Clock::now() + std::chrono::milliseconds(500);
        for (;;) {
            if (!response.empty() && response[0] != 1)
                throw std::runtime_error("unexpected slave address");
            if (response.size() >= 2 && response[1] != 3 && response[1] != 0x83)
                throw std::runtime_error("unexpected function code");
            if (response.size() >= 3 && response[1] == 3 && response[2] != 4)
                throw std::runtime_error("unexpected register byte count");
            const bool exception = response.size() >= 2 && response[1] == 0x83;
            const std::size_t expected_size = exception ? 5 : 9;
            if (response.size() == expected_size) break;
            const std::size_t next_size = response.size() < 2 ? 2 :
                (!exception && response.size() < 3 ? 3 : expected_size);
            wait_ready(port.fd, POLLIN, receive_deadline);
            std::uint8_t buffer[9]{};
            const ssize_t n = read(port.fd, buffer, next_size - response.size());
            if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            check_system(static_cast<int>(n), "read");
            response.insert(response.end(), buffer, buffer + n);
        }
        const std::size_t size = response.size();
        const auto received_crc = static_cast<std::uint16_t>(response[size - 2]) |
                                  (static_cast<std::uint16_t>(response[size - 1]) << 8);
        if (crc16(response.data(), size - 2) != received_crc)
            throw std::runtime_error("response CRC mismatch");
        if (response[1] == 0x83) {
            std::fprintf(stderr, "Modbus exception: 0x%02X\n", static_cast<unsigned>(response[2]));
            return 2;
        }
        for (int i = 0; i < 2; ++i) {
            const unsigned value = (static_cast<unsigned>(response[3 + 2 * i]) << 8) |
                                    response[4 + 2 * i];
            std::printf("register[%d] = %u\n", i, value);
        }
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
    return 0;
}
```

```bash
g++ -std=c++17 -Wall -Wextra -O2 -pthread rs485_read.cpp -o rs485_read

# 以下是两种接线条件的示例，不能据设备名推断实际能力。
./rs485_read /dev/ttyS4 kernel
./rs485_read /dev/ttyUSB0 auto
```

示例中 500 ms 是读取该次响应的应用截止时间，不是“RTU 字符间超时”，也不是所有仪表的通用响应时间。代码未实现完整 t1.5/t3.5 状态机、噪声重同步、迟到响应隔离、自动重试或业务确认；应在明确需求后使用成熟协议栈或完善这些机制。生产服务还应在关闭/重开设备、掉线、线程退出和未完成写操作时维护一致的事务状态。

## RS-485 故障应该怎样排查？

| 现象 | 优先检查 |
| --- | --- |
| 没有 tty 设备 | UART/USB 驱动、设备树、引脚复用、转换器枚举 |
| TX 有字节、A/B 没有波形 | 收发器供电、DI/RO 接线、DE 极性与使能 |
| 有波形但对端无响应 | A/B 极性、波特率、校验/停止位、从站地址、功能与寄存器 |
| 自己发什么就读到什么 | 本地回显、接收器发送时未关闭；不要当作业务响应 |
| 响应首字节丢失 | 主站释放 DE 太晚，接收器开启太慢，或驱动/转换器切换不合适 |
| 请求末尾或 CRC 被截断 | 发送完成判断错误，过早撤销 DE |
| 短线正常、长线 CRC 错误 | 终端、支线、双绞线、共模、偏置、收发器和速率 |
| 单节点正常、多节点不稳 | 地址重复、并发发送、偏置重复、负载和拓扑 |
| 收到 0x83 等异常功能码 | 先校验 CRC，再解析异常码与寄存器表，不直接归类为线路断开 |
| CRC 正确但数值错误 | 寄存器偏移、字节序/字序、符号、浮点编码和比例系数 |
| 指令已发送但设备未动作 | 协议响应、执行状态、故障/联锁条件、实际状态反馈 |

排查时同时观察 UART TX/RX 与 A/B、DE：只有应用日志无法证明请求最后一个停止位是否真的发完。逻辑分析仪可分析 UART 字符序列，示波器用于差分电平、反射和换向时序；普通单端分析仪不能不加合适接口就直接按 TTL 连接所有 RS-485 现场线路。

## 实验与验证边界

先用两只已确认引脚、电压与方向控制的收发器做短线半双工通信，再接入寄存器表明确的仪表。预期完整接收两个寄存器值，且正常响应与异常响应都通过 CRC 检查。记录请求 / 响应及 DE 波形，确认最后停止位没有被截断，也没有压住从站应答。

随后分别验证无响应、错误校验参数、响应分段到达和错误 CRC 的有限退出路径，再增加线长与节点。用户态程序中的时间戳不能代替线上测量。本文未进行 RS-485 实机读写；2026-10-19 只做过当时版本的语法检查。示例依赖 Linux 头文件与驱动能力，不能在 macOS 本机直接编译成板端程序。

## 自测与学习顺序

| 问题 | 关键回答点 |
| --- | --- |
| UART、RS-232、RS-485、Modbus 有什么关系？ | 字符串行化、电气接口、上层报文分别分层 |
| RS-485 为什么不是直接接 TX/RX？ | 单端逻辑与差分驱动不同，需要收发器 |
| 两个节点同时发送会自动仲裁吗？ | 不会，需要上层总线访问规则；区别于 CAN |
| 为什么需要终端和偏置？ | 终端处理反射，偏置/failsafe 处理无驱动状态 |
| 差分还要考虑地吗？ | 共模范围、受控参考路径、隔离与保护设计 |
| 为什么 write 成功仍可能丢末尾？ | 入队不等于移位完成，DE/RE 与驱动时序 |
| 一次 read 为什么可能不是一帧？ | 字节流、驱动/USB 缓冲、协议长度、CRC与时间约束 |
| Modbus 超时能否无限重发写命令？ | 可能已经执行，要处理幂等性、迟到响应和业务反馈 |

建议先做 UART 逻辑侧回环，理解字符格式和 raw 模式；再用两只收发器做短线半双工收发，观察 DE 时序；最后接入已知寄存器表的设备，增加 CRC、超时与错误日志。回环能验证部分串口软件路径，不能证明长线、多节点、电气裕量或设备业务正常。

## 参考

- [Linux 6.6 RS-485 接口](https://docs.kernel.org/6.6/driver-api/serial/serial-rs485.html)
- [Modbus 应用协议](https://www.modbus.org/file/secure/modbusprotocolspecification.pdf)
- [Modbus 串行链路 V1.02](https://www.modbus.org/file/secure/modbusoverserial.pdf)
- [TI RS-485 设计指南](https://www.ti.com/lit/an/slla272d/slla272d.pdf)

[返回 RK3588 学习导航](/notes/rk3588/)
