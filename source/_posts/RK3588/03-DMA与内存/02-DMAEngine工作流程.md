---
title: "DMAEngine 工作流程"
date: 2026-10-23 15:55:37
updated: 2026-10-23 15:55:37
categories:
  - "学习"
  - "RK3588"
  - "03-DMA与内存"
permalink: /notes/rk3588/03-dma与内存/02-dmaengine工作流程/
series: "RK3588"
series_order: 12
---

面向内核外设驱动的 DMA client。示例接口基于 Linux 6.6，控制器特性和 RK3588 BSP 接线以对应 binding 与内核实现为准。

## DMAEngine 在系统中的位置

DMAEngine 为内核外设驱动提供通用 DMA 控制器接口。控制器驱动实现 channel、描述符和完成机制；UART、SPI、I²S 等外设驱动作为 client 请求与自己匹配的 channel。是否使用 DMA、哪些方向可用，由控制器、外设硬件、设备树和驱动共同决定，不能按 RK3588 这个型号统一推断。

```text
用户态应用 → 外设子系统 API → 外设驱动（DMA client）
                              ↓ 请求/配置/提交
                         DMAEngine 框架
                              ↓
                         DMA 控制器驱动
                              ↓
                         内存 ↔ 外设 FIFO
```

设备树中的 `dmas` 是 DMA 控制器 phandle 和由该控制器 binding 定义的参数，`dma-names` 由外设驱动用于按名称请求。不要把参数直接当成物理地址或不经核验的 channel 编号。绑定基础见 [设备树语法与驱动绑定](/notes/rk3588/01-设备树与驱动基础/01-设备树语法与驱动绑定/)。

## 一次传输的完整控制流程

| 阶段 | 常见接口 | 主要检查 |
| --- | --- | --- |
| 请求 channel | `dma_request_chan(dev, "tx")` | `IS_ERR()`；处理 `-EPROBE_DEFER`，名称对应 DT 和驱动 |
| 配置外设端 | `dmaengine_slave_config()` | FIFO 总线地址、宽度、burst 与外设要求 |
| 准备内存 | DMA API / SG | 使用 DMA 控制器对应设备映射，检查成功及段数 |
| 准备描述符 | `dmaengine_prep_slave_sg()` | 返回非空；控制器支持该能力和方向 |
| 设置完成回调 | descriptor callback | 回调上下文不能执行可睡眠的长任务 |
| 提交 | `dmaengine_submit()` | `dma_submit_error(cookie)`；此后 descriptor 归 DMAEngine |
| 启动待处理项 | `dma_async_issue_pending()` | submit 只是提交，不能认为硬件已开始或完成 |
| 等待完成 | callback、completion、状态查询 | 区分完整成功、错误和超时 |
| 停止与收尾 | terminate/synchronize、unmap、release | 确认硬件及回调都结束，再释放关联资源 |

一些外设还要求先后使能 FIFO、DMA request、时钟和中断。实际顺序必须来自该控制器与外设驱动，通用流程不能替代硬件启动时序。

## 发送 SG：内核局部片段

以下以 Linux 6.6 为接口阅读基线。片段仅展示一笔内存到外设的准备与提交，不是完整驱动；`chan` 已成功请求并完成 slave config，`sgl/original_nents` 来自有效且存活的内存，`done` 已初始化。真实驱动还要处理移除、外设状态、超时和资源拥有者。

```c
#include <linux/completion.h>
#include <linux/dmaengine.h>
#include <linux/dma-mapping.h>

static void tx_done(void *arg)
{
    complete(arg);  /* 只做通知；重处理留给可睡眠的工作上下文。 */
}

/* 局部片段：以下语句置于外设发送函数内。 */
struct device *dma_dev = dmaengine_get_dma_device(chan);
int mapped_nents = dma_map_sg(dma_dev, sgl, original_nents, DMA_TO_DEVICE);
if (!mapped_nents)
    return -EIO;

struct dma_async_tx_descriptor *desc = dmaengine_prep_slave_sg(
    chan, sgl, mapped_nents, DMA_MEM_TO_DEV,
    DMA_PREP_INTERRUPT | DMA_CTRL_ACK);
if (!desc) {
    dma_unmap_sg(dma_dev, sgl, original_nents, DMA_TO_DEVICE);
    return -EIO;
}
desc->callback = tx_done;
desc->callback_param = &done;
dma_cookie_t cookie = dmaengine_submit(desc);
if (dma_submit_error(cookie)) {
    dma_unmap_sg(dma_dev, sgl, original_nents, DMA_TO_DEVICE);
    return cookie;
}
dma_async_issue_pending(chan);
/* 后续等待完成或进入取消路径；此处不能马上解除映射。 */
```

SG 交给硬件使用映射后的 `mapped_nents`；`dma_unmap_sg()` 使用映射前的 `original_nents`。同步同一映射也必须使用相同 DMA 设备。`dmaengine_get_dma_device(chan)` 取得的设备不应随意替换为外设 client 的 `dev`。

完成回调参数不能指向提前退出函数的局部栈对象。上例 `done` 的作用域必须覆盖传输及回调；实际驱动通常把请求状态放进受生命周期管理的上下文中。成功 submit 后不要继续读写 `desc`，需要的 cookie 和业务状态应另外保存。

## 超时与退出：先停止，再释放

流程伪代码：展示收尾的必要分支。

```text
等待完成通知
├─ 成功：核对传输结果和外设状态 → 解除映射 → 归还缓冲
└─ 超时/停止：禁止新任务 → 禁止外设继续发起请求（依硬件时序）
               → 在可睡眠上下文 dmaengine_terminate_sync(chan)
               ├─ 成功：确认回调与传输已停止 → unmap → 释放内存
               └─ 失败：保留可能被访问的资源，进入设备恢复/故障隔离
移除驱动：完成上述收敛 → dma_release_channel(chan)
```

`dmaengine_terminate_sync()` 可能睡眠，不能在持 spinlock、IRQ 或 DMA 完成回调等不允许睡眠的位置调用。需要从回调等场景发起停止时，先 `dmaengine_terminate_async()`，再由合适上下文调用 `dmaengine_synchronize()`，确认完成后才能释放回调引用的资源。失败或无法确认停止时，不能继续假定缓冲区安全。

终止传输可能不会对每个被中止 descriptor 调用普通完成回调；停止路径必须自己收敛等待者、状态和资源，不能永远等待“正常完成”。仅调用 `dma_release_channel()` 不是完整取消协议。

## Cyclic DMA、吞吐与延迟

音频等持续流可使用控制器支持的 `dmaengine_prep_dma_cyclic()`：一块循环缓冲区分多个 period，硬件运行到 period 边界时通知，直到显式停止。总长度、period 大小、对齐和方向要符合控制器能力。一个 period 的通知不等于整块环形缓冲停止，CPU 访问与覆盖窗口应由 ring 的生产/消费位置决定。

一次性 SG 适合描述有限传输；cyclic 适合连续循环流；memcpy 能力和 slave 能力是不同的 capability，不能把能服务 UART FIFO 的 channel 自动当作可做任意内存复制。

大 burst、大缓冲和更多排队项可能提高吞吐，也会改变响应延迟、资源占用和其他总线主设备的等待。短消息还需考虑配置 DMA 的成本，应以实际外设驱动策略和测量判断。

## 建议实验与记录

1. 查目标外设的 binding、`dma_request_chan()` 调用与板端 DT，说明 tx/rx 对应关系。
2. 使用现有驱动的 DMA 和 PIO 路径对照不同消息长度，记录 CPU 时间、有效带宽、端到端延迟和错误计数。
3. 对可控驱动测试停止、超时和模块移除，验证无悬空回调、未归还缓冲或退出后 DMA。
4. cyclic 场景记录 period 回调间隔与 overrun/underrun，确认消费者来不及处理时如何恢复。

板端设备、权限、内核日志的基础排查见 [硬件与驱动分层排查](/notes/rk3588/06-调试与可靠性/01-硬件与驱动分层排查/)。

## 自测

- submit 和 issue_pending 分别做什么？
- 为什么 prep 使用 mapped_nents，而 unmap 使用 original_nents？
- 超时后为什么不能直接销毁 completion、SG 或数据内存？
- cyclic 的 period 完成和整个通道停止有什么区别？

## 官方参考

- [Linux 6.6 DMAEngine client guide](https://www.kernel.org/doc/html/v6.6/driver-api/dmaengine/client.html)
- [Linux 6.6 DMAEngine provider guide](https://www.kernel.org/doc/html/v6.6/driver-api/dmaengine/provider.html)
- [Linux 6.6 DMAEngine 接口声明](https://github.com/torvalds/linux/blob/v6.6/include/linux/dmaengine.h)
- [Linux 6.6 DMA API](https://www.kernel.org/doc/html/v6.6/core-api/dma-api.html)

[返回 RK3588 学习导航](/notes/rk3588/)
