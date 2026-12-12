---
title: "UART、RS-232 与串口编程"
date: 2026-10-23 15:57:54
updated: 2026-10-23 15:57:54
categories:
  - "学习"
  - "RK3588"
  - "02-通信协议"
permalink: /notes/rk3588/02-通信协议/04-uart-rs-232与串口编程/
series: "RK3588"
series_order: 7
---

从 UART 引脚上的电气信号到一条完整的应用帧，数据要经过字符编解码、tty 和字节流解析。本篇给出 Linux 配置片段和可在 macOS / Linux 验证的完整 C++17 拆包程序；没有访问实际串口。

## UART、RS-232、RS-485 与 USB 转串口

UART 是异步收发器及其字符收发机制，没有单独时钟线；它不统一定义设备地址、业务帧、CRC 或命令。MCU / SoC 内部 UART 控制器通常连接逻辑电平 TX/RX，具体电压域可能不同，要查 RK3588 板卡原理图，不能一概假定为 3.3 V。

| 名称 | 所在层次 | 典型关系 |
| --- | --- | --- |
| UART | 字符串行化与硬件模块 | TX / RX，可能带 RTS / CTS |
| RS-232 | 单端电气接口 | UART 经相应收发器接点对点线路 |
| RS-485 | 差分电气接口 | UART 经差分收发器，常见两线半双工 |
| USB 转串口 | USB 设备与串口功能之间的桥接 | 主机侧 USB 驱动创建 tty，另一侧电气取决于转换器 |
| CDC ACM | USB 设备类中的串口式接口模型 | 常见 `/dev/ttyACM*`，不必对应一个真实 UART 引脚 |
| Modbus RTU / 私有帧 | 应用层协议 | 说明字节的边界、命令和数据含义 |

直接连接兼容电平的 UART，通常 TX 接对方 RX，RX 接对方 TX，并满足参考地要求。RS-232 电压与极性不同，不能直接接 SoC 引脚；RS-485 的 A/B 也不是 UART TX/RX。DB9、排针或“串口”标签本身不能证明电气标准。

USB 转换器可能是 TTL/CMOS、RS-232 或 RS-485 型，先核对产品说明。Linux 的 `ttyS*`、`ttyUSB*`、`ttyACM*` 是驱动创建的接口名称，不能从名称单独确定另一端的接线与业务。USB 类和枚举继续看[USB 枚举与设备接口](/notes/rk3588/02-通信协议/07-usb枚举与设备接口/)。[Linux 6.6 USB serial](https://docs.kernel.org/6.6/usb/usb-serial.html)、[Linux 6.6 CDC ACM](https://docs.kernel.org/6.6/usb/acm.html)

## 起始位、数据位、校验位与停止位

普通 UART 在每个字符起始边沿建立本地采样时序，按配置位周期采样，下一字符再重新识别起始位。双方速率误差、采样位置和线路边沿必须落在硬件容差内；它不是 I2C 的共享 SCL，也不是 CAN 的 TQ / SJW 机制。

`115200 8N1` 表示 115200 baud、8 数据位、无校验、1 停止位；再加起始位，一个字符占 10 个比特时间：

```text
连续字符的理论字节率 = 115200 / 10 = 11520 B/s
一个字符时间 = 10 / 115200 ≈ 86.8 µs
```

上层帧头、校验和间隙还会降低有效载荷速率。以 8N1 发送 `0x55` 为例，通常低位先发：

```text
空闲=1 → START=0 → D0 D1 D2 D3 D4 D5 D6 D7 → STOP=1
                     1  0  1  0  1  0  1  0
```

8E1 另加偶校验，一个字符共 11 位。校验位只能检测部分字符错误，不代替业务帧的长度、序号和 CRC。字符格式一致也不保证业务协议相同。RS-485 + 标准 Modbus RTU 的无校验 / 停止位规定另见[RS-485 与 Modbus RTU](/notes/rk3588/02-通信协议/05-rs-485与modbus-rtu/)。

## Linux 的 tty 配置与设备占用

应用经 tty / termios 访问串口，控制器驱动处理 FIFO、中断和可能的 DMA。先检查设备对应的硬件和占用，避免向调试控制台或登录终端发送业务帧：

```bash
# ttyS4 只是示例，不表示本板固定使用该 UART。
ls /sys/class/tty
readlink -f /sys/class/tty/ttyS4/device
stty -F /dev/ttyS4 -a
fuser /dev/ttyS4
```

默认终端可能开启回显、规范模式、换行转换、软件流控；二进制协议需要明确关闭这些处理。`cfmakeraw()` 提供 raw 起点，之后显式设置速率、字符位、校验、停止位与流控。[Linux 6.6 TTY 驱动模型](https://docs.kernel.org/6.6/driver-api/tty/tty_driver.html)、[Linux termios 手册](https://man7.org/linux/man-pages/man3/termios.3.html)

下面是 **Linux C++17 函数片段**，不含 `main()`。调用前确认路径、电平和对端均支持 115200/8N1，调用后由上层负责 read/write、有限等待与 close。成功返回 fd，失败抛出异常；这不是完整通信程序。

<!-- example: uart-open-8n1 / platform: linux-cpp17 / kind: function-fragment -->

```cpp
#include <cerrno>
#include <cstring>
#include <stdexcept>
#include <string>
#include <fcntl.h>
#include <termios.h>
#include <unistd.h>

int open_uart_115200_8n1(const char* path) {
    const int fd = open(path, O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0)
        throw std::runtime_error(std::string("open: ") + std::strerror(errno));
    try {
        const auto check = [](int result, const char* operation) {
            if (result < 0)
                throw std::runtime_error(std::string(operation) + ": " + std::strerror(errno));
        };
        termios config{};
        check(tcgetattr(fd, &config), "tcgetattr");
        cfmakeraw(&config);
        config.c_cflag &= ~(CSIZE | PARENB | CSTOPB | CRTSCTS);
        config.c_cflag |= CS8 | CLOCAL | CREAD;
        config.c_iflag &= ~(IXON | IXOFF | IXANY);
        config.c_cc[VMIN] = 0;
        config.c_cc[VTIME] = 0;
        check(cfsetispeed(&config, B115200), "cfsetispeed");
        check(cfsetospeed(&config, B115200), "cfsetospeed");
        check(tcsetattr(fd, TCSANOW, &config), "tcsetattr");
    } catch (...) {
        close(fd);
        throw;
    }
    return fd;
}
```

`O_NOCTTY` 避免把设备作为进程控制终端，`O_NONBLOCK` 配合 `poll()` 由应用管理截止时间。本片段固定关闭 RTS/CTS 硬件流控，不能直接套到需要该流控的模块。termios 的 `VMIN / VTIME` 在阻塞非规范读取中控制最小字节数和等待；不要与非阻塞 `poll` 截止时间混成一套互相矛盾的等待规则。

`write()` 可能短写，要推进偏移并处理 `EINTR / EAGAIN`，直到写完或截止；写入成功通常只说明进入内核 / 驱动，不证明对端收到。`tcdrain()` 的完成语义还要结合驱动与 USB 转换器确认，等待也不能被误当作业务 ACK。RS-485 的方向释放和末尾停止位更需要波形验证。

## 一次 read 与一条业务消息没有固定对应

同一条帧可能分两次到达，也可能两条帧在一次 read 中返回；这是字节流分块，常被称为“半包 / 粘包”。它不表示 UART 在线上丢失了字符边界，而是应用自己的多字节报文边界没有由系统调用保留。

解析器应保存未完成部分、校验长度、识别完整帧，然后继续处理剩余字节。收到一个固定长度数组，不代表数组里的每个字节都有效；必须以 read 返回的实际数量喂入解析器。下列示例只验证拆包，不涉及 UART IO。

## C++17：可在 macOS 验证的增量拆包与自测

这是 **完整、可运行的纯 C++17 程序** `uart_frame_parser.cpp`，没有 Linux 头文件、设备操作或额外依赖。教学协议为：

```text
AA 55 | LEN | TYPE | SEQ | PAYLOAD[LEN] | XOR
帧长 = LEN + 6；LEN 为 0…32；所有字段都是单字节。
XOR = LEN ^ TYPE ^ SEQ ^ 每个 payload 字节，不包括 AA 55。
```

`TYPE` 和 `SEQ` 只交给上层，本例不执行命令或实现去重。XOR 用于演示校验失败，检错强度弱；正式协议应按故障模型选择 CRC 等，并明确版本、字节序、最大长度和超时。

解析过程逐字节输入，每次尽量排空：噪声按字节丢弃；坏长度 / 坏校验丢弃当前候选帧的第一个字节，继续查找帧头；未收齐则保留。帧头出现在正常 payload 中时，不会擅自拆帧。内部候选缓冲最多一条最大帧；输出集合的大小仍取决于调用者本次喂入多少帧。

<!-- example: uart-frame-parser / platform: portable-cpp17 / kind: full-program -->

```cpp
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <vector>

struct Frame {
    std::uint8_t type;
    std::uint8_t seq;
    std::vector<std::uint8_t> payload;
};

class Parser {
public:
    static constexpr std::size_t max_payload = 32;
    std::vector<Frame> feed(const std::uint8_t* bytes, std::size_t count) {
        std::vector<Frame> frames;
        for (std::size_t i = 0; i < count; ++i) {
            pending_.push_back(bytes[i]);
            drain(frames);
        }
        return frames;
    }
    // 上层在明确的协议接收期限到达或设备重连后调用。
    void reset() { pending_.clear(); }
    std::size_t pending() const { return pending_.size(); }
    std::size_t bad_length() const { return bad_length_; }
    std::size_t bad_checksum() const { return bad_checksum_; }
private:
    std::vector<std::uint8_t> pending_;
    std::size_t bad_length_ = 0;
    std::size_t bad_checksum_ = 0;

    void drain(std::vector<Frame>& frames) {
        for (;;) {
            if (pending_.empty()) return;
            if (pending_[0] != 0xaa) {
                pending_.erase(pending_.begin());
                continue;
            }
            if (pending_.size() < 2) return;
            if (pending_[1] != 0x55) {
                pending_.erase(pending_.begin());
                continue;
            }
            if (pending_.size() < 3) return;
            const std::size_t payload_size = pending_[2];
            if (payload_size > max_payload) {
                ++bad_length_;
                pending_.erase(pending_.begin());
                continue;
            }
            const std::size_t frame_size = payload_size + 6;
            if (pending_.size() < frame_size) return;
            std::uint8_t checksum = 0;
            for (std::size_t i = 2; i + 1 < frame_size; ++i)
                checksum ^= pending_[i];
            if (checksum != pending_[frame_size - 1]) {
                ++bad_checksum_;
                pending_.erase(pending_.begin());
                continue;
            }
            frames.push_back(Frame{pending_[3], pending_[4],
                std::vector<std::uint8_t>(pending_.begin() + 5,
                                         pending_.begin() + 5 + payload_size)});
            pending_.erase(pending_.begin(), pending_.begin() + frame_size);
        }
    }
};

void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

int main() {
    try {
        // 人工已知字节：02 ^ 10 ^ 01 ^ 11 ^ 22 = 20。
        const std::vector<std::uint8_t> a{0xaa, 0x55, 2, 0x10, 1, 0x11, 0x22, 0x20};
        const std::vector<std::uint8_t> b{0xaa, 0x55, 0, 0x20, 2, 0x22};
        Parser half;
        require(half.feed(a.data(), 4).empty(), "half frame was emitted");
        const auto completed = half.feed(a.data() + 4, a.size() - 4);
        require(completed.size() == 1 && completed[0].type == 0x10 &&
                completed[0].seq == 1 &&
                completed[0].payload == std::vector<std::uint8_t>({0x11, 0x22}),
                "half frame did not reassemble");
        std::cout << "PASS half-frame\n";

        Parser glued;
        auto both = a;
        both.insert(both.end(), b.begin(), b.end());
        const auto joined = glued.feed(both.data(), both.size());
        require(joined.size() == 2 && joined[0].seq == 1 && joined[1].seq == 2 &&
                joined[1].payload.empty(), "glued frames were not split");
        std::cout << "PASS glued-frames-and-empty-payload\n";

        Parser length;
        std::vector<std::uint8_t> invalid{0xaa, 0x55, 33, 0x00, 0x00};
        invalid.insert(invalid.end(), a.begin(), a.end());
        const auto after_length = length.feed(invalid.data(), invalid.size());
        require(length.bad_length() == 1 && after_length.size() == 1 &&
                after_length[0].seq == 1, "bad length did not recover");
        std::cout << "PASS invalid-length\n";

        Parser checksum;
        auto damaged = a;
        damaged.back() ^= 1;
        damaged.insert(damaged.end(), b.begin(), b.end());
        const auto after_checksum = checksum.feed(damaged.data(), damaged.size());
        require(checksum.bad_checksum() == 1 && after_checksum.size() == 1 &&
                after_checksum[0].seq == 2, "bad checksum did not recover");
        std::cout << "PASS bad-checksum\n";

        Parser noisy;
        std::vector<std::uint8_t> noise{0, 0x55, 0xaa};
        noise.insert(noise.end(), a.begin(), a.end());
        require(noisy.feed(noise.data(), noise.size()).size() == 1,
                "overlapping header was lost");
        std::cout << "PASS noise-and-overlapping-header\n";

        Parser bytewise;
        std::size_t emitted = 0;
        for (std::uint8_t byte : both) emitted += bytewise.feed(&byte, 1).size();
        require(emitted == 2 && bytewise.pending() == 0, "one-byte feeds failed");
        std::cout << "PASS bytewise-input\n";

        Parser boundary;
        std::vector<std::uint8_t> maximum{0xaa, 0x55, 32, 0x30, 3};
        maximum.insert(maximum.end(), 32, 0x7e);
        maximum.push_back(0x13); // 20 ^ 30 ^ 03；32 个 7e 异或为 0。
        const auto largest = boundary.feed(maximum.data(), maximum.size());
        require(largest.size() == 1 && largest[0].payload.size() == 32,
                "maximum payload failed");
        require(boundary.feed(a.data(), 4).empty(), "partial frame unexpectedly completed");
        boundary.reset();
        require(boundary.pending() == 0 && boundary.feed(b.data(), b.size()).size() == 1,
                "reset did not discard stale partial frame");
        std::cout << "PASS max-payload-and-reset\n";
        std::cout << "ALL 7 TESTS PASSED\n";
    } catch (const std::exception& error) {
        std::cerr << "FAIL: " << error.what() << '\n';
        return 1;
    }
    return 0;
}
```

```bash
c++ -std=c++17 -Wall -Wextra -Werror -O2 uart_frame_parser.cpp -o uart_frame_parser
./uart_frame_parser
```

2026-10-23，本程序已在当前 macOS 环境用 Clang C++17、`-Wall -Wextra -Werror -pedantic` 和 AddressSanitizer / UndefinedBehaviorSanitizer 编译运行，7 组自测通过。预期输出 7 行 `PASS ...`，最后为 `ALL 7 TESTS PASSED`；任何失败返回退出码 1。测试覆盖半帧、粘帧、空载荷、非法长度、校验失败、噪声 / 重叠帧头、逐字节输入、最大长度与重连清理。这里只执行纯算法自测，没有证明真实串口、USB 转换器或 MCU 正常。

合法长度却一直收不齐的候选帧，需要上层根据协议期限决定丢弃和重同步；解析器不能凭一次 read 没数据就断言帧超时。`reset()` 不改变错误计数，也不能保证迟到响应不被误认作新请求；还需会话、序号和业务状态配合。

## 把解析器接到 IO：顺序与失败处理

以下是 **逻辑伪代码**，展示如何配合已有 Parser，不是可直接编译的程序：

```text
打开并配置串口 → 建立本次会话 → 设置单调时钟截止时间
while 尚未收到本次请求的完整响应:
    poll(fd, 剩余期限)
    超时: 结束本次等待，按协议清理未完成候选帧 / 请求
    EINTR: 重新计算剩余期限继续
    HUP / ERR / NVAL: 报告掉线，关闭 fd，作废旧会话
    可读:
        read(buffer, capacity)
        n > 0: 将恰好 n 字节喂给 Parser，逐条处理输出帧
        EAGAIN: 回到 poll
        其他错误 / 明确设备断开: 退出并恢复
收到响应后按会话、SEQ、TYPE 匹配，并验证业务 status
```

串口断开、重开或对端重启后，旧半帧和未完成请求应作废或按协议恢复。对“计数加一”等有副作用命令不能无限重试；超时可能只是响应丢失，优先采用幂等设定、序号去重或状态查询。

## 故障排查与实机实验

| 现象 | 优先检查 |
| --- | --- |
| 没有 tty | UART / USB 驱动、设备树、引脚复用、枚举 |
| 没有波形 | 供电、复位、TX/RX、时钟、程序路径 |
| 乱码 | 速率、8N1/8E1、逻辑电平、极性、共地与时钟误差 |
| 字节被换行 / 丢弃 | 规范模式、回显、换行转换、软件流控 |
| 前几字节正常，随后丢数据 | 消费速度、硬件流控、驱动缓冲、阻塞业务与丢弃计数 |
| 一次 read 长短不定 | 属正常字节流分块，检查增量解析与截止时间 |
| 帧正确但没动作 | 类型、序号、参数合法性、执行状态、设备故障与联锁 |

在确认没有外部驱动冲突且电平兼容的空闲 UART 上做 TX/RX 回环，先比较固定字节序列；再接入已知协议对端，验证请求 / 响应、分段接收、超时与掉线恢复。回环只覆盖本机的一部分软件与硬件路径，不能证明远端业务与现场抗干扰。本文没有执行这些实机步骤；UART 配置片段仍需在目标 Linux 与对应驱动中验收。

## 自测

- `115200 8N1` 为什么不等于每秒 115200 字节？
- UART 数据低位先发，与应用多字节整数的大小端有什么区别？
- 为什么 USB 转串口的 tty 名称不能证明外侧就是 TTL/CMOS？
- `read()` 只返回 3 个字节时，为什么不能立即报“帧长度错误”？
- 坏长度、坏校验、未完成帧分别如何恢复？
- 为什么 write 成功、tcdrain 返回和业务执行成功要分开？
- 对端已执行但响应丢了，怎样避免重试导致重复动作？

## 参考

- [Linux 6.6 TTY 驱动模型](https://docs.kernel.org/6.6/driver-api/tty/tty_driver.html)
- [Linux termios 手册](https://man7.org/linux/man-pages/man3/termios.3.html)：用户态字符格式、raw 模式与读取控制。
- [Linux 6.6 USB serial](https://docs.kernel.org/6.6/usb/usb-serial.html)与[CDC ACM](https://docs.kernel.org/6.6/usb/acm.html)
- [ADI UART 时钟精度说明](https://www.analog.com/en/resources/technical-articles/determining-clock-accuracy-requirements-for-uart-communications.html)

[返回 RK3588 学习导航](/notes/rk3588/)
