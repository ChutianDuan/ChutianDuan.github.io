---
title: "RGA 图像预处理"
date: 2026-10-23 15:55:37
updated: 2026-10-23 15:55:37
categories:
  - "学习"
  - "RK3588"
  - "04-摄像头与AI流水线"
permalink: /notes/rk3588/04-摄像头与ai流水线/03-rga图像预处理/
series: "RK3588"
series_order: 17
---

聚焦 RK3588 的二维图像加速：导入、裁剪、缩放、颜色转换、letterbox 和任务完成。RGA 不执行模型推理。

## 版本依据与验证边界

接口骨架以 librga 1.10.6 系列头文件为阅读依据，并结合 Rockchip 官方 RGA 开发指南、FAQ 与示例。公开仓库 `main` 的内容可能继续变化；实际编译、支持的核心和 fence FD 所有权以目标 BSP 的头文件、动态库、内核驱动为准。

下面不是已验证的某块开发板工程。先用固定图像确认格式、ROI、stride、色彩和输出内容，再接入真实摄像头与 NPU。模型输入部分见 [RKNN 模型输入与推理](/notes/rk3588/04-摄像头与ai流水线/04-rknn模型输入与推理/)，地址与共享见 [DMA-BUF](/notes/rk3588/03-dma与内存/04-dma-buf共享-同步与生命周期/)。

## RGA 加速哪一部分

典型处理链是：

```text
V4L2 输出缓冲区 → RGA 裁剪/缩放/颜色转换 → 模型输入缓冲区 → RKNN 推理
```

CPU 负责调度、错误处理与后处理；RGA 处理支持的二维图像操作；NPU 执行神经网络。
RGA 不执行 YOLO 的卷积、NMS，也不会读取模型后自动决定预处理方式。
DMA-BUF 可以避免一些 CPU 整帧复制，但 RGA 仍然从内存读图像、向内存写结果。
原始 1920×1080 NV12 经 RGA 生成 640×640 RGB，输入和输出一般是两个不同的缓冲区。

RK3588 搭载两颗 RGA3 核心和一颗 RGA2 核心。功能、可访问内存、格式和缩放限制存在差异；不能把某一核心的能力当作全平台所有任务的能力。
官方 FAQ 还指出不同核心的缩放取样可能造成轻微位置差异；要求输出稳定时应核对调度结果和指定核心的条件。
参考：[librga 官方 FAQ](https://github.com/airockchip/librga/blob/main/docs/Rockchip_FAQ_RGA_CN.md)。

## 提交前先写清楚缓冲区契约

每个缓冲区至少记录这些信息：

| 项目 | 必须核实的内容 |
| --- | --- |
| 来源与所有者 | V4L2、DMA heap、RKNN 或其他分配器；由谁负责释放 |
| 身份 | DMA-BUF FD、V4L2 buffer index、RGA handle、RKNN tensor memory |
| 有效图像 | 宽、高、像素格式、平面数 |
| 实际存储 | 每平面 stride、容量、偏移、平面起点和连续性 |
| 色彩解释 | RGB/BGR、YUV 矩阵、full/limited range |
| 访问状态 | 正被谁读写，哪个完成条件允许下一次访问 |

同一个整数 FD 只是一个文件描述符，并不说明图像格式、平面布局或模型输入类型。
多平面 NV12M、独立平面 FD、非零 `data_offset`，不能直接伪装为从 FD 偏移 0 开始的普通连续 NV12。
若当前 IM2D 接口不能表达实际布局，应选择受支持的导入方式或先转换到兼容缓冲区。
MJPEG 等压缩数据还需要先解码，不能将其直接按 NV12 交给 RGA。

## 导入 handle 与分配内存是两件事

常用 IM2D 接口的分工是：

| 接口 | 负责什么 |
| --- | --- |
| `importbuffer_fd()` | 将外部 DMA-BUF 导入 RGA，得到 RGA 的内存引用 |
| `wrapbuffer_handle()` | 描述该内存上的图像宽高、格式和 stride |
| `imcheck()` | 提前检查部分参数、格式及硬件限制 |
| `improcess()` | 使用矩形和选项提交复合操作 |
| `releasebuffer_handle()` | 解除 RGA 对该缓冲区的引用和映射 |

`wrapbuffer_handle()` 不会分配图像数据，也不会把数据复制到另一块内存。
`releasebuffer_handle()` 不等于释放原始 DMA-BUF，更不等于把 V4L2 buffer 重新 QBUF。
对固定缓冲池，宜在初始化时导入每个缓冲区，循环中复用 handle，退出时成对解除引用。
参考：[IM2D 缓冲区接口头文件](https://github.com/airockchip/librga/blob/main/include/im2d_buffer.h)。

局部 C++ 片段：下面是返回 `bool` 的初始化函数内的接口骨架，假设单个连续 NV12 源与 RGB888 目标已经分配，且所有尺寸、容量和 stride 均已验证。
`src_bytes`、`dst_bytes` 是分配器确认的容量，须满足本版本参数类型的范围。

```cpp
// 初始化：每个池中缓冲区分别建立记录，失败时回滚已导入的 handle。
rga_buffer_handle_t sh = importbuffer_fd(src_dma_fd, src_bytes);
rga_buffer_handle_t dh = importbuffer_fd(dst_dma_fd, dst_bytes);
if (!sh || !dh) {
    if (sh) releasebuffer_handle(sh);
    if (dh) releasebuffer_handle(dh);
    return false; // 报错并终止本次初始化。
}
rga_buffer_t src = wrapbuffer_handle(
    sh, 1920, 1080, RK_FORMAT_YCbCr_420_SP, src_ws, src_hs);
rga_buffer_t dst = wrapbuffer_handle(
    dh, 640, 640, RK_FORMAT_RGB_888, dst_ws, dst_hs);
```

成功后应将 handle 和图像描述存入相应缓冲池记录，由统一清理路径管理。
本例由缓冲池统一保留源 FD，直到相应导入记录及全部在途访问结束，再按接口所有权规则关闭。
退出时应先停止新任务并等待在途任务结束，再释放 RGA handle，最后按原分配器规则销毁内存。
这类成对清理及失败回滚可参考 [官方 DMA 分配示例](https://github.com/airockchip/librga/blob/main/samples/allocator_demo/src/rga_allocator_dma_demo.cpp)。

## Letterbox：等比例缩放和边界填充

模型要求 640×640，不代表必须将 1920×1080 直接拉伸成正方形。
直接缩放的横向比例为 `640/1920=1/3`，纵向比例约为 `640/1080=0.593`，会改变物体形状。

对采用等比例 letterbox 的模型：

```text
s = min(目标宽 / ROI宽, 目标高 / ROI高)
缩放宽 W' = 按参考实现取整(ROI宽 × s)
缩放高 H' = 按参考实现取整(ROI高 × s)
left + right = 目标宽 - W'
top + bottom = 目标高 - H'
```

1920×1080 到 640×640 的例子正好得到 `s=1/3`、内容 640×360，上下各填 140 像素。
填充值必须匹配训练/验证实现；某些 YOLO 使用 RGB `(114,114,114)`，并非所有模型都如此。
若差值为奇数，两侧不能都使用同一个向下取整值；须明确哪一侧多一个像素。
还应匹配参考实现的取整、是否允许放大、是否按模型步长调整输出大小等配置。

一种实现是先填充目标 RGB 缓冲区，再把源图像缩放、转换后写入目标中心矩形。
IM2D 提供矩形输入与输出接口，可参考 [官方矩形缩放示例](https://github.com/airockchip/librga/blob/main/samples/resize_demo/src/rga_resize_rect_demo.cpp)。

## 填充、复合操作和颜色转换的限制

局部 C++ 片段：以下是返回 `bool` 的每帧处理函数内的骨架，假设目标 padding 已正确写入并完成同步。

```cpp
im_rect sr = {0, 0, 1920, 1080};
im_rect dr = {0, 140, 640, 360};

IM_STATUS st = imcheck(src, dst, sr, dr);
if (st != IM_STATUS_NOERROR) {
    // 记录 imStrError(st)；调用方按本帧状态回收资源。
    return false;
}
st = improcess(src, dst, {}, sr, dr, {},
               -1, nullptr, nullptr, IM_SYNC);
if (st != IM_STATUS_SUCCESS) {
    return false; // 不得将失败结果作为有效输入提交给 NPU。
}
return true;
```

`imcheck()` 成功通常返回 `IM_STATUS_NOERROR`，执行成功返回 `IM_STATUS_SUCCESS`；不要把两者混成一个值。
不同 C/C++ 接口及历史重载的参数不同，应直接核对本机头文件。
`imcheck()` 通过也不保证运行时内存导入、驱动调度及实际执行一定成功。
参考：[IM2D 单任务接口](https://github.com/airockchip/librga/blob/main/include/im2d_single.h)、[状态枚举](https://github.com/airockchip/librga/blob/main/include/im2d_type.h)。

RK3588 的 color fill 在官方 FAQ 所述平台由 RGA2 支持，涉及其 4 GiB 内存寻址限制。
因此，`imfill(dst, full_rect, 0x00727272)` 不能保证适用于任意 RKNN 分配出来的 FD。
需要核验实际分配器和调度核心；也可在缓冲区空闲时按缓存契约用 CPU 初始化 padding，再由 RGA 只写内容区。
参考：[官方 FAQ 的 RGA2 寻址与 color fill 限制](https://github.com/airockchip/librga/blob/main/docs/Rockchip_FAQ_RGA_CN.md)。

“RGA 支持缩放、转换和填充”也不等于任意组合都只需一次硬件提交。
图像格式组合、缩放倍数、矩形对齐和核心能力均应检查。
NV12→RGB 必须匹配 BT.601/BT.709 等矩阵及量程；RGB/BGR 通道顺序也必须一致。
可参考 [官方色彩空间配置示例](https://github.com/airockchip/librga/blob/main/samples/cvtcolor_demo/src/rga_cvtcolor_csc_demo.cpp)，按摄像头实际色彩信息配置，而非默认猜测。

## 裁剪后如何还原检测框

例如 ROI 左上角为 `(320,180)`，宽高为 `1280×720`，这些数值满足常见 NV12 的偶数对齐条件。
裁剪能提高 ROI 内目标在模型输入中的有效占比，但会失去 ROI 外的信息。
实际允许的矩形仍须满足所选 RGA 核心和格式要求。

应随每帧保存 `roi_x、roi_y、roi_w、roi_h、W'、H'、left、top`。
按实际取整后的尺寸定义 `sx=W'/roi_w`、`sy=H'/roi_h`，而非只保存理想缩放比例。
将模型输入上的点 `(xm,ym)` 还原到原图：

```text
x原图 = roi_x + (xm - left) / sx
y原图 = roi_y + (ym - top)  / sy
```

该 ROI 到 640×640 时，内容为 640×360，`sx=sy=0.5`，`top=140`。
模型输入点 `(100,200)` 对应原图 `(320+100/0.5, 180+60/0.5)=(520,300)`。
检测框应先按模型定义转换成正确的角点/坐标单位，再做逆映射与边界裁剪。
若输出坐标已由其他后处理还原，就不能再重复减 padding 或除缩放比例。
上述公式没有包含旋转、翻转和镜像；启用这些操作时还需要组合相应坐标变换。

## RGA 的同步与异步模式

同步模式适合作为第一版正确性基线：处理接口成功返回后，再交出输入、使用输出。

异步模式适合在已有缓冲池和状态机后引入：

1. 先占用目标槽位，禁止其他线程写入。
2. 提交 RGA 任务，检查返回状态及 release fence 是否有效。
3. 保存本次任务与源 `index`、目标槽位、帧号的对应关系。
4. 在其他 CPU 工作之后，等待对应任务完成。
5. 完成成功：归还源帧，并把目标槽位发布为 READY。
6. 提交或等待失败：不发布不完整输出，进入错误恢复路径。

常见 IM2D C++ 接口中，`sync = 0` 为异步，输出 release fence 可交给 `imsync(fence_fd)` 等待；`improcess()` 等接口还支持 acquire fence。签名及支持条件以本机头文件、库、驱动配套版本为准。[Rockchip RGA 开发指南](https://github.com/airockchip/librga/blob/main/docs/Rockchip_Developer_Guide_RGA_EN.md)

**Fence FD 的所有权要单独核对。** `imsync()`、向下游传入 acquire fence 是否消费或关闭 FD，以及失败路径如何处理，必须按所用 SDK 的契约或实现确定。不要在文档未明确时机械地添加一次 `close()`，也不要把 DMA-BUF FD 当作一次性 fence 关闭。

Rockchip 官方异步示例展示了“前一任务 release fence → 后一任务 acquire fence → 等待最后任务”的依赖链，可用于核对实际调用顺序；示例不能替代对本机版本 FD 所有权的检查。[RGA async_demo](https://github.com/airockchip/librga/blob/main/samples/async_demo/src/rga_async_demo.cpp)

旧 RGA/RGA2 驱动的异步等待与 Multi_RGA 的按任务 fence 机制有差异，不能把旧版的进程级等待行为直接套到 RK3588 的某一个任务上。[RGA FAQ：Q1.6](https://github.com/airockchip/librga/blob/main/docs/Rockchip_FAQ_RGA_EN.md)

## 验证顺序与完成标准

1. 记录内核 RGA/NPU 驱动、librga、RKNN Runtime、转换工具和模型版本。
2. 先用固定图像验证裁剪位置、RGB/BGR、色彩矩阵、stride 和 padding。
3. 将 RGA 输出按实际行布局保存，对照参考预处理，而不是忽略 stride 直接连续写文件。
4. 再检查检测框逆映射，并用同一批图像比较模型输出和最终检测精度。
5. 加入共享内存后，分别验证导入失败、RGA 失败、RKNN 超时等路径不会提前复用缓冲区。
6. 长时间运行检查 handle/FD 泄漏，再比较 CPU 占用、吞吐、端到端延迟与丢帧率。

RGA 驱动版本可能从 `/sys/kernel/debug/rkrga/driver_version` 或 `/proc/rkrga/driver_version` 查看，路径取决于 BSP；不存在时不能直接判定没有 RGA。
RKNN 可查询 `RKNN_QUERY_SDK_VERSION`；还应确认程序实际加载的是预期动态库。
RGA 与 OpenCV 的插值和色彩舍入可能不同，只比较耗时不够。
官方示例也要求根据系统 RGA/MMZ 实现配套头文件与库，见 [RKNPU2 API 示例说明](https://github.com/rockchip-linux/rknpu2/blob/master/examples/rknn_api_demo/README_CN.md)。

这一阶段应先跑通同步 RGA、固定缓冲池、单 RKNN context 的正确链路，再逐步加入 fence 和多缓冲流水线。

## stride、同步与异常处理的关联

IM2D `wstride` 通常以像素计，V4L2 `bytesperline` 以字节计，不能把字段值直接互抄。格式、平面和示例推导见 [图像格式、stride 与色彩](/notes/rk3588/04-摄像头与ai流水线/02-图像格式-stride与色彩/#Stride-的单位必须分别核对)。每块固定池缓冲区初始化时导入一次，逐帧复用图像描述与 handle，退出时等在途任务结束再释放。

异步等待超时只表示尚未确认任务完成，源帧不能因此立即 QBUF，目标槽位也不能标为 FREE。停止、等待、取消与故障恢复须由应用统一协调；流程见 [实时流水线与缓冲池管理](/notes/rk3588/04-摄像头与ai流水线/05-实时流水线与缓冲池管理/)。CPU 写 padding 时还需遵守分配器的 CPU 访问与缓存同步协议；纯设备间流转不必每帧额外建立 CPU 访问区间。

板端版本、驱动日志和长稳检查见 [硬件与驱动分层排查](/notes/rk3588/06-调试与可靠性/01-硬件与驱动分层排查/)。

## 自测

- importbuffer_fd、wrapbuffer_handle 和 releasebuffer_handle 分别做什么？
- 1920×1080到640×640的letterbox尺寸与padding是多少？
- ROI与整数取整改变后，检测框应保存哪些逆映射参数？
- imcheck通过为什么仍可能执行失败？
- RGA等待超时后，为什么不能立刻归还源帧和目标槽位？

## 官方参考

- [librga 官方开发指南](https://github.com/airockchip/librga/blob/main/docs/Rockchip_Developer_Guide_RGA_CN.md)
- [librga 官方 FAQ](https://github.com/airockchip/librga/blob/main/docs/Rockchip_FAQ_RGA_CN.md)
- [IM2D buffer API](https://github.com/airockchip/librga/blob/main/include/im2d_buffer.h)
- [IM2D single API](https://github.com/airockchip/librga/blob/main/include/im2d_single.h)
- [RGA async demo](https://github.com/airockchip/librga/blob/main/samples/async_demo/src/rga_async_demo.cpp)
- [RGA 色彩配置示例](https://github.com/airockchip/librga/blob/main/samples/cvtcolor_demo/src/rga_cvtcolor_csc_demo.cpp)

[返回 RK3588 学习导航](/notes/rk3588/)
