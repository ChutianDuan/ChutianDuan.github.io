---
title: "USB 枚举与设备接口"
date: 2026-10-23 15:57:54
updated: 2026-10-23 15:57:54
categories:
  - "学习"
  - "RK3588"
  - "02-通信协议"
permalink: /notes/rk3588/02-通信协议/07-usb枚举与设备接口/
series: "RK3588"
series_order: 10
---

USB 不只是几根数据线，还包括主机角色、枚举、描述符、端点、传输和设备类。本篇追踪 USB 摄像头如何变成 Linux 的 V4L2 采集设备。命令是目标 Linux 的检查示例，未在当前板卡执行。

## 先分清连接器、供电、链路与角色

Type-A、Type-B、Type-C 等描述连接器形式，USB 2.0 / SuperSpeed 等描述链路能力；Type-C 口可能只接 USB 2.0，也可能承载其他模式，不能从外形或线缆“能充电”判断数据能力。充电、USB 数据、Type-C 角色协商等属于相关但不同的机制。

USB 2.0 使用 D+ / D− 等信号，更新链路还需要额外高速差分通道。连接 USB 外设时也要考虑 VBUS、参考连接、PHY、电源使能和线缆。主控具备 USB 控制器，不表示所有引出端口都能作为 Host 使用。

| 角色 / 组件 | 负责什么 | 排查时关注什么 |
| --- | --- | --- |
| Host | 发起和调度总线传输，枚举设备 | 主机控制器、端口、电源与驱动 |
| Device | 响应主机请求，暴露设备功能 | 固件描述符、设备类、端点与运行状态 |
| Hub | 连接并扩展下游拓扑 | 上游速率、共享带宽、供电与端口连接 |
| Linux Gadget | Linux 作为 USB 设备时的驱动框架 | UDC、功能与配置，不是外接设备的 Host 驱动 |
| 双角色控制器 | 由板级配置与协商选择当前角色 | 实际支持、设备树、PHY 与角色切换 |

RK3588 通过 Host 连接 USB 摄像头时，和把 RK3588 作为 Gadget 接到电脑，是两条不同路径。设备树里的角色、控制器状态与电源资源要与硬件连接一致，不能靠应用层打开一个文件来补足。Host / Gadget 的区分见 [Linux 6.6 USB Host API](https://docs.kernel.org/6.6/driver-api/usb/usb.html)。

## 枚举：主机怎样知道接上了什么

下面是理解流程的简化示意，具体时序与请求由 USB core 和设备实现处理：

```text
端口检测到连接 → 复位与速率协商 → 获取设备描述信息
  → 分配总线地址 → 读取配置 / 接口 / 端点等描述符
  → 选择配置 → 接口与驱动匹配 → 功能子系统暴露使用入口
```

与 UART / SPI 的常见板内连接不同，USB 有标准化枚举机制。枚举出的 VID/PID 是厂商 / 产品标识，不是固定物理端口地址，也不能单独唯一标识同型号的两台设备。Bus / Device number 通常随连接变化；序列号是否可用于稳定识别，要看设备是否提供可靠且唯一的值。

枚举成功能证明主机读到了描述符，并不保证视频流、存储读写或串口业务正常。设备也可能枚举后因供电、固件或信号问题反复复位。

## 描述符层次：设备、配置、接口、端点

| 对象 | 意义 | 例子 |
| --- | --- | --- |
| Device | 整个 USB 设备的基本信息 | VID/PID、设备版本、字符串索引 |
| Configuration | 一套可选功能组合及资源描述 | 当前选择的配置 |
| Interface | 某项功能的接口，驱动通常在接口层绑定 | 视频控制、视频流、音频、厂商接口 |
| Alternate setting | 同一接口的不同运行方式 | 视频接口不同带宽的传输设置 |
| Endpoint | 具有方向和类型的通信端点 | bulk IN、isochronous IN 等 |

IN / OUT 以 **主机视角**命名：IN 是设备到主机，OUT 是主机到设备。端点号和方向共同参与端点地址；默认控制端点 0 有其双向控制传输规则，不能简单当成另一个单向数据端点。

一个复合设备可以同时提供摄像头、麦克风和其他功能，涉及多个接口和驱动。`lsusb` 中一条设备记录不一定只对应一个 `/dev` 节点，驱动也不保证必须创建某个统一的 `/dev/usbXXX`。描述符与接口绑定模型见 [Linux 6.6 USB Host-side model](https://docs.kernel.org/6.6/driver-api/usb/usb.html#usb-host-side-api-model)。

## 四种传输类型与 URB

| 类型 | 主要特性 | 常见用途 |
| --- | --- | --- |
| Control | 请求 / 响应控制流程，默认端点用于枚举和标准请求 | 描述符、配置、类控制 |
| Bulk | 使用可用带宽，提供检错与重试机制；没有固定服务时延保证 | 存储、数据通道、部分视频流 |
| Interrupt | 主机按周期调度服务，名称不表示设备直接打断 CPU | HID、状态通知 |
| Isochronous | 为连续数据安排传输时机，错误数据不靠总线重传补齐 | 音视频流 |

周期调度不等于应用端到端硬实时，带宽也不等于有效像素率。USB 线速还要分摊包头、调度、设备处理与共享拓扑的开销；先看实际协商速率和活跃接口，再测业务吞吐。

内核 USB 驱动常用 URB（USB Request Block）描述异步请求，提交成功表示请求进入处理，完成回调才报告传输结果。USB packet、一次 URB 和一帧图像没有固定的一一对应；大图像会跨很多包和请求。驱动还要处理拔出时的取消和缓冲区生命周期，不能在请求仍被使用时释放数据。[Linux 6.6 USB Host API](https://docs.kernel.org/6.6/driver-api/usb/usb.html)

这里只解释模型，不提供自行提交 URB 的驱动代码；应用优先使用已有设备类驱动暴露的业务接口。

## 同样是 USB，应用接口为什么不同

| 设备功能 | Linux 常见驱动 / 子系统 | 应用入口示例 |
| --- | --- | --- |
| USB 转串口 | usbserial 及具体芯片驱动 | `/dev/ttyUSB*` + termios |
| CDC ACM 串口式功能 | cdc_acm | `/dev/ttyACM*` |
| USB 摄像头 | uvcvideo → V4L2 | `/dev/video*` + V4L2 ioctl |
| USB 存储 | USB 存储 / SCSI / 块层 | 块设备、分区和文件系统 |
| USB 键鼠 | HID / input | input 子系统 |

这些节点取决于功能、驱动和系统配置，不由物理连接器的形状决定。不要因为设备出现在 `lsusb` 就对 `/dev/bus/usb` 进行原始访问，绕开已经工作的类驱动；需要自定义 USB 协议时再明确接口所有权与适合的用户态方案。

## 实例：USB → UVC → V4L2 追踪

前提是目标 Linux 已装 `usbutils`、`v4l-utils` 和可用的 udev 工具，摄像头实际接到 Host 端口，当前账户有必要的读取权限。下面是 **Linux 命令片段**，以 `video0` 等名称示意，实际节点必须通过枚举确定。

<!-- example: usb-uvc-v4l2-trace / platform: linux-shell / kind: inspection-commands -->

```bash
# 1. 列出 USB 设备和拓扑、接口驱动、协商速率。
lsusb
lsusb -t

# 2. 列出 V4L2 设备归属及其节点，不先假定 video0 是目标。
v4l2-ctl --list-devices
ls /sys/class/video4linux

# 3. 对已经选中的 video0 向上追踪 USB 接口。
cat /sys/class/video4linux/video0/name
readlink -f /sys/class/video4linux/video0/device
readlink -f /sys/class/video4linux/video0/device/driver
udevadm info --query=property --name=/dev/video0
udevadm info --attribute-walk --name=/dev/video0

# 4. 查询该节点的能力和格式；这些命令不启动视频采集。
v4l2-ctl --device=/dev/video0 --all
v4l2-ctl --device=/dev/video0 --list-formats-ext
```

预期在 `lsusb -t` 找到摄像头对应的 Video 接口及 `Driver=uvcvideo`，V4L2 节点的 sysfs 祖先可对应到相同 USB 端口路径。能力查询应帮助区分真正图像采集节点与元数据等节点；同一摄像头可能创建多个 video 节点，不能简单选择编号最小者。

根据 `lsusb` 中看到的实际 VID/PID，读取目标设备描述符：

```bash
# 先替换为已枚举设备的十六进制 VID:PID；占位值不能直接照抄。
usb_vid_pid='VID:PID'
lsusb -v -d "$usb_vid_pid"
```

重点对照 `bInterfaceClass` / 子类、endpoint 类型与方向、alternate settings、最大包大小等；描述符查询权限不足时先保留错误信息，不据此推断“没有端点”。同型号多台设备可能匹配相同 VID/PID，还要结合总线端口路径与序列号定位。

```text
USB 控制器 / Host / PHY / 端口供电
  → USB 设备枚举与接口匹配
  → uvcvideo 理解 UVC 视频控制与传输
  → V4L2 暴露格式、控制项、缓冲队列与采集节点
  → 应用采集 / 解码 / 转换 / 推理
```

UVC 是 USB Video Class；V4L2 是 Linux 视频设备 API。UVC 摄像头可以走不同 USB 传输方式，不能把所有 UVC 都写成 isochronous。MIPI 摄像头也可能暴露 V4L2 节点，因此“看到 `/dev/video0`”不证明底层是 USB。

UVC 控制项可以映射到 V4L2 控制；设备的厂商扩展还可能涉及 XU（Extension Unit），不能假设任意私有控制都能用标准亮度控件操作。[Linux 6.6 UVC 驱动](https://docs.kernel.org/6.6/userspace-api/media/drivers/uvcvideo.html)

到这里完成的是归属与能力检查。实际 `REQBUFS → QBUF → STREAMON → DQBUF` 采集、单平面 / 多平面、格式和队列生命周期继续看[V4L2 摄像头采集](/notes/rk3588/04-摄像头与ai流水线/01-v4l2摄像头采集/)；图像是否能导出共享缓冲还取决于具体驱动能力，见[DMA-BUF](/notes/rk3588/03-dma与内存/04-dma-buf共享-同步与生命周期/)。本文未实际枚举、打开或采集当前板卡的 USB 摄像头。

## 供电、速率与共享拓扑

设备看似在线但打开视频失败时，先看实际格式、分辨率、帧率以及压缩方式，再计算负载。示例：1920 × 1080、YUYV 2 B/像素、30 fps 的纯像素数据约为：

```text
1920 × 1080 × 2 × 30 = 124416000 B/s ≈ 995 Mbit/s
```

这还没有协议开销，显然不能因为摄像头支持该分辨率，就认定这组未压缩参数能通过 480 Mbit/s 链路稳定传输。摄像头可能在这一模式使用 MJPEG、降低帧率或要求更高链路速率，必须看实际枚举与协商结果。

多个摄像头通过同一 Hub / 上游链路会共享资源；仅换一个物理插口不一定换了上游控制器。Hub 供电、线缆质量、热插拔、电源使能与散热都可能影响长期稳定性。

## 故障分层与进一步观测

| 现象 | 优先检查 |
| --- | --- |
| lsusb 完全看不到设备 | Host 角色、VBUS、线缆、PHY、端口与供电使能 |
| 反复出现断开 / reset | 电源跌落、线缆、信号质量、固件与系统日志 |
| lsusb 有设备，无预期功能节点 | 接口类、驱动匹配、内核配置、probe 日志与权限 |
| 有 video 节点，采集能力不对 | 节点是否属于同一设备，是否为元数据 / 输出等节点 |
| 可查格式但 STREAMON 失败 | 带宽、格式、帧率、alternate setting 与驱动错误 |
| 多路一起开才失败 | 共享 Hub / 上游带宽、供电、CPU 与内存处理负载 |
| 应用 read 分块变化 | 类驱动与应用 API 的边界语义，不把 USB packet 当业务帧 |
| 业务运行中拔出后卡住 | IO 错误处理、线程退出、请求取消、资源清理与重连会话 |

必要时使用 usbmon 看请求提交和完成，区分驱动是否真正发起传输；usbmon 观测的是驱动到 Host Controller Driver 的请求，不是电气总线分析仪，不能用它证明线路波形。[Linux 6.6 usbmon](https://docs.kernel.org/6.6/usb/usbmon.html)

故障记录至少关联时间、USB 端口路径、VID/PID、序列号（若可靠）、协商速率、接口驱动、对应功能节点、格式与帧率。设备重连后节点号可能变化，应重新识别，不沿用失效 fd 或旧节点归属。

## 自测

- Type-C 口能充电，为什么不能证明它支持目标数据速率？
- USB Device address、VID/PID、interface 和 endpoint 分别标识什么？
- 为什么同一个 USB 摄像头可能对应多个 video 节点？
- interrupt transfer 的名称为什么不等于“外设直接触发 CPU 中断”？
- URB 提交成功、URB 完成和完整图像帧到达之间是什么关系？
- 为什么 `lsusb` 识别设备，还需要继续验证 UVC / V4L2 和实际采集？
- USB 摄像头与 MIPI 摄像头为什么可以共用部分 V4L2 应用代码？
- 两个不同插口为什么仍可能共享同一上游链路？

## 参考

- [Linux 6.6 USB Host API](https://docs.kernel.org/6.6/driver-api/usb/usb.html)：角色、描述符、接口、端点与传输。
- [Linux 6.6 UVC 驱动](https://docs.kernel.org/6.6/userspace-api/media/drivers/uvcvideo.html)
- [Linux 6.6 usbmon](https://docs.kernel.org/6.6/usb/usbmon.html)
- [Linux 6.6 USB serial](https://docs.kernel.org/6.6/usb/usb-serial.html)与[CDC ACM](https://docs.kernel.org/6.6/usb/acm.html)

[返回 RK3588 学习导航](/notes/rk3588/)
