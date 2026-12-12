---
title: "SPI 与 spidev"
date: 2026-10-23 15:57:54
updated: 2026-10-23 15:57:54
categories:
  - "学习"
  - "RK3588"
  - "02-通信协议"
permalink: /notes/rk3588/02-通信协议/03-spi与spidev/
series: "RK3588"
series_order: 6
---

SPI 适合板内 Flash、ADC、显示与 MCU 交互。下面介绍模式、片选、Linux 器件模型，以及一条消息内完成“命令 + 读取”的完整程序。示例没有连接实际器件，参数必须来自对应器件手册。

## 数据如何在四条线上流动

典型四线 SPI 使用 SCLK、MOSI、MISO 和 CS；还需要电源与地，某些器件另有 IRQ、RESET 或电源使能脚。控制器产生 SCLK，以 CS 选择器件；MOSI 是控制器发给器件的方向，MISO 是器件发给控制器的方向，厂商也可能使用 COPI / CIPO 等术语。

```text
应用 / 器件驱动 → Linux SPI core → SPI 控制器
                                  ├─ SCLK ─→ 外设
                                  ├─ MOSI ─→ 外设
                                  ├─ MISO ←─ 外设
                                  └─ CS   ─→ 外设
```

每个时钟位都可能同时移出和移入一位，但业务协议可以要求先发命令再读数据，因此“硬件全双工”不等于命令和有效数据必须同时出现。读取时控制器仍要产生时钟，常通过发送 dummy byte 完成；dummy 的数值、额外等待周期和读写顺序由器件规定。

SPI 没有统一的目标地址与逐字节 ACK。典型多器件连接共享时钟和数据线，各用独立 CS，未选中器件需要按规范释放共享输出。并非所有设备都支持三态、菊花链或多线模式，不能随意并联。

## CPOL / CPHA 与其他必核对参数

| 模式 | CPOL：空闲 SCLK | CPHA：采样边沿 | 另一个边沿 |
| --- | --- | --- | --- |
| 0 | 低 | 第一个边沿，上升沿 | 下降沿移出 / 更新 |
| 1 | 低 | 第二个边沿，下降沿 | 上升沿移出 / 更新 |
| 2 | 高 | 第一个边沿，下降沿 | 上升沿移出 / 更新 |
| 3 | 高 | 第二个边沿，上升沿 | 下降沿移出 / 更新 |

CPHA=0 时第一位应在首个采样边沿前已稳定；不能只看“上升沿采样”就忽略空闲电平和第一位建立时间。双方模式错配可能读到位移后的数据，也可能在低速时偶尔看似正常。

还要核对 CS 有效极性、建立 / 保持时间、字长、MSB/LSB 顺序、最大 SCLK、连续读边界、命令与地址宽度、dummy cycle，以及电压域与引脚复用。`spi-max-frequency` 是约束，不保证控制器最终时钟恰好等于请求值。SPI 不会自动定义多字节寄存器的字节序。

## Linux 中控制器、器件驱动与 spidev

SPI 控制器驱动负责时钟、片选、FIFO、可能的 DMA 与中断；具体器件驱动理解寄存器和业务。Flash、传感器等若有对应 MTD、IIO 等驱动，优先使用其业务接口。spidev 是用户态原型与简单协议访问入口，不是所有 SPI 器件的默认驱动。

`/dev/spidevB.C` 中 B 是 Linux 总线号，C 是该控制器下的片选索引；它们不等于器件手册中的寄存器地址。设备节点应由驱动绑定和设备管理机制创建，不应手工造节点绕过缺失驱动。

```bash
# 只读枚举；实际设备名以目标系统为准。
ls /sys/bus/spi/devices
ls /sys/class/spidev
readlink -f /sys/bus/spi/devices/spi1.0/driver
readlink -f /sys/bus/spi/devices/spi1.0/of_node
```

Linux 6.6 官方文档明确，不再把设备树 `compatible = "spidev"` 作为受支持的通用描述。设备要有真实身份并按目标内核的匹配表或受控绑定方式接入；不能借用无关器件 compatible 让驱动“凑巧绑定”。设备树应描述硬件，绑定方式还需核对 BSP 差异。[Linux 6.6 spidev 设备创建与绑定](https://docs.kernel.org/6.6/spi/spidev.html#device-creation-driver-binding)

## CS 决定哪些字节属于同一次命令

很多器件要求 CS 从命令开始一直保持有效，直到响应读完：

```text
CS ↓ → 命令 / 地址 → dummy clocks → 接收数据 → CS ↑
```

单独 `write(fd, command, ...)` 再 `read(fd, data, ...)` 是两个操作，spidev 在它们之间会撤销 CS；器件可能把第二段解释成新的命令。`SPI_IOC_MESSAGE(N)` 可把 N 个 `spi_ioc_transfer` 组成一条消息，按顺序执行；本例两段的 `cs_change=0`，在消息内部保持 CS，正常消息结束后撤销。

这与 I2C 的 Repeated START 是不同机制，但都说明“应用调用拆成两次”可能改变线上事务边界。[Linux 6.6 spidev 基本 API](https://docs.kernel.org/6.6/spi/spidev.html#basic-character-device-api)

## C++17：同一 CS 内发送单字节命令，再读取 N 字节

以下是完整 Linux 程序 `spi_command_read.cpp`。前提：器件协议确实是 **1 字节命令，然后立即输出 N 字节；不需要额外地址、dummy cycle 或 CS 翻转**，且已经正确绑定 spidev。两段传输的空隙是否允许，也要核对器件时序。

命令、模式、时钟和读取长度由命令行显式提供；程序不猜测设备型号；命令与 dummy 字节都是真实发送，可能触发写入或其他副作用。必须先确认所选序列是该器件允许的读取方式。

<!-- example: spi-command-read / platform: linux-cpp17 / kind: full-program -->

```cpp
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <fcntl.h>
#include <unistd.h>
#include <sys/ioctl.h>
#include <linux/spi/spidev.h>

bool parse_unsigned(const char* text, unsigned long maximum, unsigned long& value) {
    if (text[0] == '-' || text[0] == '+') return false;
    errno = 0;
    char* end = nullptr;
    value = std::strtoul(text, &end, 0);
    return errno == 0 && end != text && *end == '\0' && value <= maximum;
}

int main(int argc, char** argv) {
    if (argc != 6) {
        std::fprintf(stderr, "usage: %s /dev/spidevB.C mode0to3 hz command_byte read_count\n", argv[0]);
        return 1;
    }
    unsigned long mode_arg = 0, speed_arg = 0, command_arg = 0, count_arg = 0;
    if (!parse_unsigned(argv[2], 3, mode_arg) ||
        !parse_unsigned(argv[3], 10000000, speed_arg) || speed_arg == 0 ||
        !parse_unsigned(argv[4], 255, command_arg) ||
        !parse_unsigned(argv[5], 256, count_arg) || count_arg == 0) {
        std::fprintf(stderr, "invalid mode, speed, command or count\n");
        return 1;
    }
    const int fd = open(argv[1], O_RDWR | O_CLOEXEC);
    if (fd < 0) { std::perror("open"); return 1; }
    const auto fail = [fd](const char* operation) {
        std::perror(operation);
        close(fd);
        return 1;
    };
    std::uint32_t mode = static_cast<std::uint32_t>(mode_arg);
    std::uint32_t speed = static_cast<std::uint32_t>(speed_arg);
    std::uint8_t bits = 8;
    if (ioctl(fd, SPI_IOC_WR_MODE32, &mode) < 0) return fail("SPI_IOC_WR_MODE32");
    if (ioctl(fd, SPI_IOC_WR_BITS_PER_WORD, &bits) < 0) return fail("SPI_IOC_WR_BITS_PER_WORD");
    if (ioctl(fd, SPI_IOC_WR_MAX_SPEED_HZ, &speed) < 0) return fail("SPI_IOC_WR_MAX_SPEED_HZ");
    std::uint32_t actual_mode = 0;
    if (ioctl(fd, SPI_IOC_RD_MODE32, &actual_mode) < 0) return fail("SPI_IOC_RD_MODE32");
    if (actual_mode != mode) {
        std::fprintf(stderr, "driver did not retain requested SPI mode\n");
        close(fd);
        return 1;
    }
    std::uint8_t command = static_cast<std::uint8_t>(command_arg);
    std::vector<std::uint8_t> dummy(count_arg, 0);
    std::vector<std::uint8_t> response(count_arg, 0);
    spi_ioc_transfer transfer[2]{};
    transfer[0].tx_buf = reinterpret_cast<std::uintptr_t>(&command);
    transfer[0].len = 1;
    transfer[1].tx_buf = reinterpret_cast<std::uintptr_t>(dummy.data());
    transfer[1].rx_buf = reinterpret_cast<std::uintptr_t>(response.data());
    transfer[1].len = static_cast<std::uint32_t>(response.size());
    for (auto& part : transfer) {
        part.speed_hz = speed;
        part.bits_per_word = bits;
        part.cs_change = 0;
    }
    const int completed = ioctl(fd, SPI_IOC_MESSAGE(2), transfer);
    if (completed < 0) return fail("SPI_IOC_MESSAGE");
    if (completed != static_cast<int>(1 + response.size())) {
        std::fprintf(stderr, "incomplete SPI message: %d bytes\n", completed);
        close(fd);
        return 1;
    }
    for (std::size_t i = 0; i < response.size(); ++i)
        std::printf("%s%02X", i == 0 ? "" : " ", static_cast<unsigned>(response[i]));
    std::putchar('\n');
    close(fd);
    return 0;
}
```

```bash
g++ -std=c++17 -Wall -Wextra -Werror -O2 spi_command_read.cpp -o spi_command_read
# 仅在目标 Flash 手册确认支持本序列、模式与速率后使用：
./spi_command_read /dev/spidev1.0 0 1000000 0x9f 3
```

上面命令以常见 JEDEC ID 读取形式说明输入；并不保证所有芯片的 `0x9f` 都相同。预期输出三个原始字节，与该芯片身份表对照；`00 00 00`、`FF FF FF` 或 ioctl 成功都不能单独证明器件存在。SPI 没有统一的低层传输确认，空接或错误接线仍可能得到“成功”的传输返回。[Linux 6.6 spidev 的限制](https://docs.kernel.org/6.6/spi/spidev.html)

程序只支持 8 位字长、默认 MSB first、低有效 CS 的普通四线访问；教学上限 10 MHz 和 256 字节不代表器件安全值或控制器硬限制。它是同步 API 示例，没有统一的用户态硬超时参数，等待受驱动控制。对业务恢复要求严格时，应通过驱动和系统监控设计有界故障处理；不要在 ioctl 不明状态下盲目重发有副作用的命令。

## DMA 与大块传输的关系

SPI 控制器驱动可能根据长度与能力选择轮询、中断或 DMA；用户态用了 spidev 并不代表一定走 DMA。DMA 负责搬运，不能补救错误的模式、片选或器件命令，也不自动解析数据。

不要将 DMA-BUF fd 直接塞入 `spi_ioc_transfer.tx_buf`，该字段在 spidev API 中表达用户缓冲区地址。跨设备共享与同步另见[DMA-BUF 共享、同步与生命周期](/notes/rk3588/03-dma与内存/04-dma-buf共享-同步与生命周期/)。

## 故障排查与实验

| 现象 | 优先检查 |
| --- | --- |
| 没有 spidev 节点 | 控制器 / 子节点、pinctrl、驱动匹配、占用关系 |
| CS 没动作 | 片选编号与极性、节点、是否真正调用传输 |
| CS 正常但无 SCLK | 时钟、控制器驱动、消息长度与错误返回 |
| 全 0 / 全 FF | 供电、MISO 接线、CS、复位、读取协议，不凭返回成功下结论 |
| 数据错一位 | CPOL / CPHA、首位建立、采样边沿与频率 |
| 命令正常、读阶段无效 | CS 是否中断、地址 / dummy cycle、器件准备时间 |
| 低速正常、高速不稳 | 边沿、布线、电容、电压域、探头负载与器件时序 |
| 偶发内容损坏 | 并发访问、缓冲区生命周期、长度与驱动日志 |

先在确认总线未连接冲突器件、逻辑电平相容的条件下用 MOSI–MISO 回环观察移位；回环只能验证部分控制器和接线，不验证目标器件协议。再读取已知身份，并用逻辑分析仪核对模式与 CS，示波器检查边沿。本文未执行回环或真实器件读取，代码与预期仅用于后续受控验证。

## 自测

- CPOL 与 CPHA 分别决定什么？为什么“上升沿采样”还不够？
- 读取时为什么仍要发送时钟或 dummy byte？
- `write()` 再 `read()` 与 `SPI_IOC_MESSAGE(2)` 的 CS 行为有何区别？
- 为什么读取不存在的器件也可能没有 ioctl 错误？
- 为什么配置了 SPI 控制器，不一定出现 spidev 节点？
- 控制器走 DMA 与 SPI 命令被正确执行有什么关系？

## 参考

- [Linux 6.6 SPI userspace API](https://docs.kernel.org/6.6/spi/spidev.html)：绑定、模式、消息、片选与接口限制。
- [Analog Devices：SPI 接口原理](https://www.analog.com/en/resources/analog-dialogue/articles/introduction-to-spi-interface.html)

[返回 RK3588 学习导航](/notes/rk3588/)
