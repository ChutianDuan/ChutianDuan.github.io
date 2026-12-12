---
title: "GPIO、中断、时钟与电源资源"
date: 2026-10-23 15:50:08
updated: 2026-10-23 15:50:08
categories:
  - "学习"
  - "RK3588"
  - "01-设备树与驱动基础"
permalink: /notes/rk3588/01-设备树与驱动基础/02-gpio-中断-时钟与电源资源/
series: "RK3588"
series_order: 2
---

> 解决的问题：外设为什么在 DTS 中启用后仍不能工作，驱动怎样按正确顺序获取和管理硬件资源。以 Linux 6.6 驱动接口为阅读基线；以下代码均为教学片段，未编译为板级驱动，也未在目标板执行。

## 1. 通信之前，还有一条资源链

一个 I²C 传感器能否正常读到数据，通常取决于：

```text
电源稳定 → 时钟满足要求 → 引脚复用正确 → 解除复位
    → 总线访问 → 中断/数据通路 → 向应用暴露接口
```

实际顺序、稳定时间和复位脉冲必须按器件手册决定。摄像头还有 I²C 控制链路和 CSI-2 图像链路，前者成功不代表后者成功。音频 Codec 也可以通过 I²C/SPI 控制、通过 I²S 传输音频。

| 资源 | 设备树中的常见描述 | 驱动使用的接口或框架 |
|---|---|---|
| 引脚复用与电气配置 | `pinctrl-names`、`pinctrl-0` | pinctrl，常由设备核心选取默认状态 |
| 数字输入/输出 | `reset-gpios`、`enable-gpios` | GPIO descriptor API |
| 中断 | `interrupt-parent`、`interrupts` | IRQ domain、`request_threaded_irq()` 等 |
| 时钟 | `clocks`、`clock-names` | Common Clock Framework |
| 电源 | `vdd-supply` 等 | regulator framework |
| 复位控制器 | `resets`、`reset-names` | reset controller framework |
| MMIO 寄存器 | `reg` | 资源获取、`ioremap`、`readl/writel` |

GPIO 不是一种报文协议，MMIO 是寄存器访问方式。资源属性名必须满足设备 binding，不能只因驱动想使用它就任意添加到已有硬件节点。

## 2. pinctrl 与 GPIO 各管什么

SoC 的一个引脚可能复用为 GPIO、UART TX、I²C SDA 或其他功能。pinctrl 决定复用功能，以及上拉、下拉等平台支持的引脚配置；GPIO 框架则操作已适用的数字输入/输出。

常见问题包括：设备树启用了 UART，但对应引脚仍被另一设备占用；把需要开漏的线配置成推挽；或者误用不同电压域。RK3588 引脚电平应查板级原理图，不能统一假定为 3.3 V。

下例是**假想 I²C 器件的 DTS 局部片段**，展示资源之间的引用。它依赖所在树已定义的 `i2c0`、`gpio1`、`vcc_3v3` 和 `demo_default_pins`，以及自定义 `example,demo-sensor` binding/驱动，不是可直接写入当前板卡的配置。

```dts
#include <dt-bindings/gpio/gpio.h>
#include <dt-bindings/interrupt-controller/irq.h>

&i2c0 {
    pinctrl-names = "default";
    pinctrl-0 = <&demo_default_pins>;
    status = "okay";

    sensor@48 {
        compatible = "example,demo-sensor";
        reg = <0x48>;
        vdd-supply = <&vcc_3v3>;
        reset-gpios = <&gpio1 5 GPIO_ACTIVE_LOW>;
        interrupt-parent = <&gpio1>;
        interrupts = <6 IRQ_TYPE_LEVEL_LOW>;
    };
};
```

`5` 和 `6` 是本例 GPIO provider 的线偏移，不是排针编号或 Linux 全局 GPIO 编号；中断的 cell 编码也需服从 provider 的 binding。示例中两个引脚不应再配置成 UART 等复用功能。

## 3. GPIO 的逻辑值与物理电平

新驱动优先使用 descriptor API，而非手工计算 GPIO 全局编号：

```c
/* probe 内局部片段：dev 是有效的 struct device *。 */
#include <linux/err.h>
#include <linux/gpio/consumer.h>

struct gpio_desc *reset;

reset = devm_gpiod_get(dev, "reset", GPIOD_OUT_HIGH);
if (IS_ERR(reset))
    return dev_err_probe(dev, PTR_ERR(reset), "get reset GPIO\n");

/* 逻辑 1：使复位有效；逻辑 0：释放复位。 */
gpiod_set_value_cansleep(reset, 0);
```

`"reset"` 对应 `reset-gpios`。`GPIOD_OUT_HIGH` 指初始**逻辑值**为 1；若节点是 `GPIO_ACTIVE_LOW`，物理引脚为低电平。`gpiod_set_value_cansleep(reset, 0)` 在该配置下会输出高电平。

这里的预期是取得复位线并释放复位，释放时机仍需放在正确的上电流程中。它不是完整 probe，不能跳过手册要求的上电等待。

GPIO 若来自 I²C 扩展芯片，访问可能睡眠。在进程上下文或 IRQ 线程中用 `_cansleep` 接口；硬中断里不能直接进行这类访问。是否可睡眠可用 `gpiod_cansleep()` 辅助判断，不能仅凭“GPIO 操作很短”推断。

用户态临时实验可使用 `/dev/gpiochip*` 和 libgpiod；工具 1.x/2.x 的命令语法不同，应先看本机帮助。GPIO line offset 也需核对。已经由内核驱动管理的复位、供电线不应由实验程序同时接管。

## 4. 时钟、regulator 与 reset-controller

这些框架都体现 provider/consumer 关系。驱动请求 `"vdd"`，设备树通过 `vdd-supply` 指向实际电源；驱动请求 `"core"` 时钟，binding 中的 `clock-names` 将其与 `clocks` 的对应项关联。

### 4.1 获取资源不是启用资源

以下是**局部资源获取片段**，假设 binding 中将电源和时钟定义为必需、控制器复位定义为可选：

```c
#include <linux/clk.h>
#include <linux/err.h>
#include <linux/regulator/consumer.h>
#include <linux/reset.h>

/* d 的字段是对应类型的句柄，dev 为当前设备。 */
d->vdd = devm_regulator_get(dev, "vdd");
if (IS_ERR(d->vdd))
    return dev_err_probe(dev, PTR_ERR(d->vdd), "get vdd\n");

d->clk = devm_clk_get(dev, "core");
if (IS_ERR(d->clk))
    return dev_err_probe(dev, PTR_ERR(d->clk), "get core clock\n");

d->rst = devm_reset_control_get_optional_exclusive(dev, NULL);
if (IS_ERR(d->rst))
    return dev_err_probe(dev, PTR_ERR(d->rst), "get reset controller\n");
```

`devm_` 主要管理句柄/对象释放，不能把获取句柄理解成已经开启供电或时钟。执行了 `regulator_enable()`、`clk_prepare_enable()` 后，仍需要配对的关闭路径。

可选接口只适用于硬件设计确实可选的资源；不能把必需电源改成可选来隐藏设备树缺失。`-EPROBE_DEFER` 应返回给框架，等待资源提供者就绪，不应被改成“忽略错误继续启动”。

### 4.2 上电与失败回滚

下面用**流程伪代码**表示一种器件的顺序；具体先后必须按该器件要求调整：

```text
初始状态：复位有效、未启用本驱动的电源/时钟引用
    regulator_enable(vdd)      失败 → 返回错误
    等待供电稳定
    clk_prepare_enable(clk)    失败 → regulator_disable(vdd)，报告回滚错误
    reset_control_deassert()   失败 → 关时钟、撤销电源引用
    GPIO 释放外部复位
    等待器件启动，读取 ID/状态
                              失败 → 重新复位，再按反序回滚
成功：登记资源已开启，进入正常工作
```

关闭时先停硬件任务、中断和 DMA，确认不再访问资源，再复位、关闭时钟并撤销电源引用。关闭/回滚接口也可能失败，驱动应保留错误证据，而不是继续假定设备已停止。

共享 regulator 的引用计数尚未归零时，`regulator_disable()` 不一定使物理电源关闭。不要用 `regulator_force_disable()` 代替常规配对释放，否则可能影响同电源上的其他设备。

Runtime PM 用来协调空闲时的暂停和恢复。初学时先把单次启动/停止和错误回滚实现正确，再将同样的电源时序纳入 runtime suspend/resume；不能为了省电在 DMA 尚未完成时直接关时钟。

## 5. 中断：触发方式、服务和消除来源

需要区分 GPIO/硬件中断输入、设备树的中断描述符和 Linux 动态分配的 IRQ 号。不要把 `interrupts` 中某个数字直接当成 `request_irq()` 的 IRQ 号。

| 触发方式 | 含义 | 常见问题 |
|---|---|---|
| 上升沿/下降沿 | 电平发生指定变化时触发 | 未及时采样、硬件锁存或屏蔽期间的行为需核对 |
| 高电平/低电平 | 源保持有效电平时持续请求 | 没清除设备状态，退出 handler 后马上再次触发 |

对平台设备，常用 `platform_get_irq()` 获取已解析的 Linux IRQ；I²C client 通常通过 `client->irq` 取得框架解析结果。实际流程由子系统决定。

以下是**非共享中断的注册片段**，`demo_irq_thread` 和 `d` 必须已实现并初始化：

```c
#include <linux/interrupt.h>
#include <linux/platform_device.h>

int irq, ret;

irq = platform_get_irq(pdev, 0);
if (irq < 0)
    return irq;

ret = devm_request_threaded_irq(&pdev->dev, irq, NULL,
                               demo_irq_thread, IRQF_ONESHOT,
                               dev_name(&pdev->dev), d);
if (ret)
    return dev_err_probe(&pdev->dev, ret, "request IRQ\n");
```

这里不传主 handler，IRQ 核心用默认主 handler 唤醒线程；`IRQF_ONESHOT` 使 IRQ 在线程处理期间保持屏蔽。触发类型由已经正确配置的固件/IRQ 层提供。共享 IRQ 必须先识别是否为本设备来源，不能机械套用这一片段。

IRQ 线程可以执行允许睡眠的 I²C 状态读取；硬中断处理函数不能。线程中仍需读状态、处理数据、按器件协议清除中断来源。`IRQF_ONESHOT` 不能代替清除硬件状态。

注册 IRQ 后它就可能执行。共享状态和锁应先初始化，硬件中断源应在准备好之后才开启。停止时要屏蔽设备中断源、等待 handler 结束、取消后续 work，然后再释放它们访问的数据，见[执行上下文与同步](/notes/rk3588/01-设备树与驱动基础/03-驱动执行上下文与同步机制/)。

## 6. 排查实验与预期

下面是**只读检查命令示例**，在已确认的 Linux 测试板上使用；本次未执行：

```bash
# 查看中断计数，比较业务前后变化；不能把固定行号当成设备身份。
cat /proc/interrupts

# debugfs 需已由系统挂载，接口和权限取决于配置。
cat /sys/kernel/debug/clk/clk_summary
cat /sys/kernel/debug/regulator/regulator_summary
ls /sys/kernel/debug/pinctrl
```

实验按“触发一次设备事件 → 观察中断增量 → 观察驱动读状态/唤醒 → 应用收到结果”记录证据。预期每层有对应变化；中断计数不变可能是接线/触发配置问题，暴涨可能是源未清除。计数增加仍不能证明应用拿到了正确数据。

不能仅凭 debugfs 状态证明真实引脚电压或波形。必要时用万用表/逻辑分析仪分别核对电源、复位、时钟和通信信号。系统没有某个 debugfs 节点也不自动代表硬件没有该能力。

## 7. 自测

1. `GPIO_ACTIVE_LOW` 下，逻辑 1 对应什么物理电平？
2. 为什么 I²C GPIO 扩展器的引脚不能直接在硬中断里操作？
3. 为什么设备树中的 GPIO bank、line offset、排针编号和 Linux IRQ 不能混用？
4. `devm_clk_get()` 成功为什么还需要 enable 和 disable？
5. 发生中断风暴时，为什么只加 `IRQF_ONESHOT` 可能无效？
6. DMA 超时后，可以先关闭外设电源、再释放缓冲区吗？需要哪些完成或停止保证？

## 参考资料

- [Linux 6.6：GPIO consumer API](https://www.kernel.org/doc/html/v6.6/driver-api/gpio/consumer.html)
- [Linux 6.6：GPIO 属性映射](https://www.kernel.org/doc/html/v6.6/driver-api/gpio/board.html)
- [Linux 6.6：pinctrl](https://www.kernel.org/doc/html/v6.6/driver-api/pin-control.html)
- [Linux v6.6：线程化 IRQ 接口与实现](https://github.com/torvalds/linux/blob/v6.6/kernel/irq/manage.c)
- [Linux 6.6：Common Clock Framework](https://www.kernel.org/doc/html/v6.6/driver-api/clk.html)
- [Linux 6.6：regulator consumer API](https://www.kernel.org/doc/html/v6.6/power/regulator/consumer.html)
- [Linux 6.6：reset controller API](https://www.kernel.org/doc/html/v6.6/driver-api/reset.html)

[返回 RK3588 学习导航](/notes/rk3588/)
