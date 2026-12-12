---
title: "RKNN 模型输入与推理"
date: 2026-10-23 15:55:37
updated: 2026-10-23 15:55:37
categories:
  - "学习"
  - "RK3588"
  - "04-摄像头与AI流水线"
permalink: /notes/rk3588/04-摄像头与ai流水线/04-rknn模型输入与推理/
series: "RK3588"
series_order: 18
---

把正确图像变成模型接受的张量，并管理运行、帧身份、共享内存与输出寿命。RGA产出RGB888并不自动满足任意模型输入。

## 版本依据与输入契约

本文同时保留两类资料：旧 RKNPU2 1.5.2 的 RK3588 RGA 共享输入示例用于说明路线，RKNN-Toolkit2 v2.3.2 公开头文件用于解释较新执行、同步与内存接口。旧示例不能当作新 SDK 的统一保证，也不能只换新头文件就调用旧动态库没有的符号。

实际运行应记录板型、内核/BSP、NPU 驱动、Runtime、转换工具、模型版本与实际加载的库。以下知识尚未在当前目标板和模型上实测；涉及布局、缓存管理、外部 FD 和 fence 的能力均需按配套版本验证。

## RKNN 预处理必须与模型转换约定一致

RGA 的 RGB888 输出是交错排列的像素数据；它不会自动变成任意模型需要的 NCHW、FP32 或 INT8 张量。
进入模型前要明确：尺寸、RGB/BGR、layout、dtype、mean/std、量化与填充颜色分别由哪一步完成。
各操作只能按模型契约执行一次，不能因为“模型是 INT8”就凭经验将图像强制转成 INT8。

例如某些官方 YOLO 转换脚本使用 `mean=[0,0,0]`、`std=[255,255,255]`。
这是转换配置的一部分；若运行路径接受原始 UINT8 图像并完成相应预处理，应用再 `/255` 可能重复归一化。
模型图本身已有除法、转换脚本配置不同或使用直接透传输入时，处理方式又不同。
参考：[官方旧版 YOLOv5 转换脚本](https://github.com/rockchip-linux/rknpu2/blob/master/examples/rknn_yolov5_demo/convert_rknn_demo/yolov5/onnx2rknn.py)。

如果确实要求应用写入仿射量化值，应按实际输入的 scale、zero point 和 dtype 范围量化：

```text
q = clamp(round(real_value / scale) + zero_point)
```

这里的 `real_value` 是模型约定的实数输入，未必是未经归一化的 0～255 像素。
不能直接把 UINT8 的内存按有符号 INT8 指针解释，就当作完成了正确量化。

## 查询模型与选择输入接口

初始化后至少打印输入输出数量、维度、格式、类型、量化参数，并核验普通属性与所用输入路径所需的 native 属性。
对动态模型，还应在设置当前形状后重新核对相应容量和布局。

| 内容 | 应采取的动作 |
| --- | --- |
| `dims`、`fmt` | 按实际 layout 解释宽高通道，不固定认为 dims[1] 就是高 |
| `type`、量化参数 | 区分模型张量和应用提交缓冲区的类型 |
| `size_with_stride` | 共享内存容量考虑硬件对齐，不能只用 `W×H×C` |
| `w_stride`、`h_stride` | 确认与 RGA 的行布局兼容，不能直接照搬示例的 ALIGN=8 |
| `pass_through` | 区分直接透传与允许 runtime 按输入描述转换的路径 |

`rknn_inputs_set()` 的输入描述与 `rknn_set_io_mem()` 的共享内存属性不能随意混用。
普通输入路径可能提供类型/布局转换，而直接绑定内存也不自动保证模型可接受其中的数据。
参考：[RKNN Runtime 张量及输入接口头文件](https://github.com/airockchip/rknn-toolkit2/blob/master/rknpu2/runtime/Linux/librknn_api/include/rknn_api.h)。

## RGA 直接写 RKNN 输入是否真实可行

可行，但需要满足两侧的内存和输入契约。
旧官方 `rknn_create_mem_with_rga_demo.cpp` 已演示：由 RKNN 创建输入内存，将其 FD 包装成 RGA 目标图像，处理后用 `rknn_set_io_mem()` 绑定该内存。
它证明共享路线存在；示例中的尺寸、ALIGN 常量、NHWC 限制和模型配置不能照搬为所有版本的保证。
参考：[官方 RGA 与 RKNN 共享输入示例](https://github.com/rockchip-linux/rknpu2/blob/master/examples/rknn_api_demo/src/rknn_create_mem_with_rga_demo.cpp)。

常见有两种方向：

| 方向 | 初始化顺序 |
| --- | --- |
| RKNN 分配，再供 RGA 写 | 查询属性 → `rknn_create_mem()` → 核验 `mem->fd` → 导入 RGA → 绑定输入 |
| 外部分配，双方导入 | 分配兼容 DMA-BUF → 导入 RGA → `rknn_create_mem_from_fd()` → 绑定输入 |

后一方向必须检查当前 runtime 对外部内存的支持、容量、offset、CPU 映射及分配器限制。
“某接口有 fd 参数”不表示它接受所有 DMA-BUF exporter 或任意非连续、带偏移图像布局。
外部分配内存始终要保留清楚的所有权记录，不能把导入的描述对象当作原始分配器。
参考：[旧 RK3588 Runtime 的外部内存与绑定声明](https://github.com/rockchip-linux/rknpu2/blob/master/runtime/RK3588/Linux/librknn_api/include/rknn_api.h)。

即使应用不再 `memcpy`，runtime 仍可能因格式转换等产生内部处理；应描述具体省掉的复制，而非直接宣称整个链路“完全零拷贝”。
NPU 仍读取该输入时，RGA 不能写入下一帧；循环重绑定也不能破坏其他在途任务。
单 context 的初始化、绑定和 run 默认应由明确的单一调度路径管理，再按 SDK 支持方式扩展并发。

## RKNN 执行模式、结果归属与缓存管理

模型输入布局与共享内存的建立见本篇前面的输入契约与共享输入部分。本节重点说明提交以后何时可读取输出、何时可复用输入。
以下扩展接口以 RKNN-Toolkit2 v2.3.2 头文件为阅读示例，不代表所有 RK3588 BSP 都提供相同能力。

### 怎样确认 NPU 不再使用某个输入槽位

采用同步基线时，先等待 RGA 完成，再执行与当前 RKNN 模式配套的推理和完成等待，最后将输入槽位归还。采用异步模式时，必须保存“提交帧号 → 输入槽位 → 完成事件”的关联。

RKNN API 有 `rknn_run_extend.non_block`、`rknn_wait()` 和会等待输出的 `rknn_outputs_get()`。还应特别区分 `RKNN_FLAG_ASYNC_MASK`：该模式可能由 outputs_get 取到上一帧结果，而非刚提交帧。因此，不能用“某次 outputs_get 成功”证明当前输入已经可覆盖。[RKNN API 的执行模式说明](https://github.com/airockchip/rknn-toolkit2/blob/v2.3.2/rknpu2/runtime/Linux/librknn_api/include/rknn_api.h)

`RKNN_FLAG_FENCE_IN_OUTSIDE`、`RKNN_FLAG_FENCE_OUT_OUTSIDE` 和 `rknn_run_extend.fence_fd` 在部分 SDK 中存在。使用外部 fence 需要核验 Runtime、NPU 驱动、初始化标志和 FD 所有权，不能仅凭头文件存在字段就认定任意 BSP 都能正确串联。初版采用 CPU 等待 RGA 后提交 NPU，更容易验证帧对应关系。

**关键问题：模型输出属于哪一帧？**

将 V4L2 `sequence`、采集时间、应用帧号、RGA 任务、RKNN 运行/输出帧号关联起来。绘制检测框时，应使用与该结果对应的原始尺寸、缩放和 padding 参数；不要把旧帧的框无条件画到最新画面上。

### 共享内存与输出也要成对管理

较新的公开 RKNN 头文件提供 `rknn_mem_sync()` 及 TO_DEVICE、FROM_DEVICE、BIDIRECTIONAL；旧 RKNPU2 1.5.2 的 RK3588 头文件没有该声明。
不能只替换新头文件就认为旧动态库实现了这个符号，须检查配套 Runtime。

| 同步模式 | 典型访问方向 |
| --- | --- |
| `RKNN_MEMORY_SYNC_TO_DEVICE` | CPU 写入后，准备交给设备读取 |
| `RKNN_MEMORY_SYNC_FROM_DEVICE` | 设备写入后，准备由 CPU 读取 |
| `RKNN_MEMORY_SYNC_BIDIRECTIONAL` | 按该内存路径与 SDK 要求做双向同步 |

这些模式描述缓存同步需求，不授权 CPU 和设备同时修改同一块内存。
CPU 写入可缓存输入、CPU 读取设备输出、纯设备间传递的需求不同；默认缓存管理及禁用自动刷新的标志也会影响调用要求。
不要无差别叠加 `DMA_BUF_IOCTL_SYNC`、`rknn_mem_sync()` 和私有 flush 接口。
参考：[较新 Runtime 头文件](https://github.com/airockchip/rknn-toolkit2/blob/v2.3.2/rknpu2/runtime/Linux/librknn_api/include/rknn_api.h)、[旧 RK3588 Runtime 头文件](https://github.com/rockchip-linux/rknpu2/blob/master/runtime/RK3588/Linux/librknn_api/include/rknn_api.h)。

通过 `rknn_outputs_get()` 获取的结果，应按 SDK 要求成对调用 `rknn_outputs_release()`；采用绑定输出内存等路径时，按该路径管理读取完成与内存生命周期。
非预分配路径返回的输出 `buf` 在 `rknn_outputs_release()` 后失效，CPU 后处理或其他消费者必须先结束访问；需要长期保留的数据应在有效期内复制到自己管理的内存。
`rknn_destroy_mem()` 释放相应 RKNN 内存对象，外部导入包装和底层分配器的所有权仍要分别确认。
不能在 NPU、CPU 后处理或其他消费者尚未结束时销毁相应内存，也不能只依赖退出进程回收所有中间资源。

## 示例：从固定输入建立同步基线

流程伪代码，不是可编译的 Runtime 程序：每个返回值都要检查，失败后只清理已成功取得的资源。

```text
加载模型 → rknn_init → 查询SDK与输入/输出属性
→ 依据实际输入路径设置dims/layout/type/quantization和容量
→ 准备固定测试图，核对RGB/BGR、letterbox、归一化由哪一层执行
→ 选择普通路径 rknn_inputs_set 或已验证的共享路径 rknn_set_io_mem
→ 等待生产者完成 → 按当前执行模式rknn_run及必要完成等待
→ 取得与本次frame_id对应的输出
→ 在有效期内后处理 → rknn_outputs_release（适用该输出路径）
→ 无在途任务后销毁输入/输出内存与context
```

首轮对照固定图像的 CPU 参考预处理与 RGA 输出，保存真实 stride 下的像素并验证 RGB/BGR、padding、矩阵和尺寸。固定输入结果可复现之后，再接摄像头；显示检测框时，结果必须带回同帧的 ROI、实际缩放尺寸和 padding，逆变换见 [RGA 预处理](/notes/rk3588/04-摄像头与ai流水线/03-rga图像预处理/#裁剪后如何还原检测框)。

接入共享池后补充输入容量不足、导入失败、RGA 失败、RKNN 超时和退出仍有在途任务的验证。先单 context、同步路径、固定缓冲池，再按 SDK 支持引入非阻塞、外部 fence 或多 context。吞吐、端到端帧龄和精度都需要对照，不能只报告一次run耗时。线程、状态和异常收敛见 [实时流水线](/notes/rk3588/04-摄像头与ai流水线/05-实时流水线与缓冲池管理/)，板端日志和版本排查见 [分层排查](/notes/rk3588/06-调试与可靠性/01-硬件与驱动分层排查/)。

## 自测

- 模型为INT8，为什么应用输入不一定应当强转为INT8？
- 普通输入与set_io_mem路径需要分别确认哪些属性？
- 为什么一次outputs_get成功不总能证明刚提交的输入可复用？
- 输出释放后，哪些指针不再有效？
- 新头文件中存在mem_sync或fence字段，为什么不能证明旧BSP可用？

## 官方参考

- [RKNN-Toolkit2 v2.3.2 Runtime API](https://github.com/airockchip/rknn-toolkit2/blob/v2.3.2/rknpu2/runtime/Linux/librknn_api/include/rknn_api.h)
- [旧 RK3588 Runtime API](https://github.com/rockchip-linux/rknpu2/blob/master/runtime/RK3588/Linux/librknn_api/include/rknn_api.h)
- [官方 RGA/RKNN 共享输入示例](https://github.com/rockchip-linux/rknpu2/blob/master/examples/rknn_api_demo/src/rknn_create_mem_with_rga_demo.cpp)
- [旧 RKNPU2 API 示例说明](https://github.com/rockchip-linux/rknpu2/blob/master/examples/rknn_api_demo/README_CN.md)
- [旧 YOLOv5 模型转换配置示例](https://github.com/rockchip-linux/rknpu2/blob/master/examples/rknn_yolov5_demo/convert_rknn_demo/yolov5/onnx2rknn.py)

[返回 RK3588 学习导航](/notes/rk3588/)
