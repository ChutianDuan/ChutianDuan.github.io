---
title: "DMA 基础与 Linux DMA API"
date: 2026-10-23 15:55:37
updated: 2026-10-23 15:55:37
categories:
  - "学习"
  - "RK3588"
  - "03-DMA与内存"
permalink: /notes/rk3588/03-dma与内存/01-dma基础与linux-dma-api/
series: "RK3588"
series_order: 11
---

从 CPU 搬运、设备访存和驱动地址映射入门。通用机制与 RK3588 BSP 的具体配置分开理解。

## DMA 解决什么问题

CPU 可以循环读取外设寄存器，把数据逐字节放入内存，这类方式常称 PIO。DMA 让具备能力的设备或 DMA 控制器直接与内存交换数据；CPU 仍要配置地址和长度、提交任务、处理完成与错误。DMA 减少逐字节搬运的 CPU 开销，不代表不占 DDR 带宽，也不代表任务立即完成。

| 概念 | 所处层次 | 典型职责 |
| --- | --- | --- |
| PIO | CPU 与外设访问方式 | CPU 读写寄存器搬运数据 |
| 中断 | 完成/事件通知方式 | 通知 CPU；中断本身不搬运整帧 |
| DMA | 硬件访存方式 | 外设或 DMA 控制器读写内存 |
| Linux DMA API | 内核地址映射与一致性接口 | 取得设备可用地址、维护映射和缓存协议 |
| DMAEngine | 通用 DMA 控制器框架 | 申请 channel、描述并提交传输 |
| DMA-BUF | 跨驱动共享缓冲区框架 | 共享对象、设备附着、引用和同步协作 |

DMA 与中断可以配合使用；也可以由软件轮询完成状态。摄像头、RGA、NPU 自身可能具备发起 DMA 的能力，不意味着应用要再申请一个通用 DMAEngine channel。用户态看到的 V4L2 ioctl、librga 或 RKNN API，通常由各自驱动处理底层 DMA。

以下内核局部片段以 Linux 6.6 的通用接口解释概念，不是可独立加载的 RK3588 驱动。真实硬件的 DMA mask、寄存器、启动/停止顺序和一致性属性必须来自对应设备资料及 BSP。

## 首先理解四种地址

| 地址                   | 使用者              | 含义                           |
| -------------------- | ---------------- | ---------------------------- |
| CPU 虚拟地址（VA） | 用户态及内核 CPU 代码 | 用户态 `mmap()`、内核分配或映射所得地址 |
| 物理地址（PA）             | DDR 内存系统         | 数据实际所在的物理位置                  |
| IOVA                 | RGA/NPU 等 DMA 设备 | IOMMU 地址空间中的地址               |
| DMA 地址（`dma_addr_t`） | 设备驱动             | 提供给设备的总线地址，可以是 IOVA，也可能是直通地址 |

这四个概念不能混为一谈。

例如，一个设备使用 IOMMU 时：

```text
CPU 用户虚拟地址
0x00007F8000000000
         │
         │ CPU MMU
         ▼
DDR 物理地址
0x0000000100000000

设备 DMA 地址 / IOVA
0x40000000
         │
         │ IOMMU
         ▼
同一个 DDR 物理地址
0x0000000100000000
```

以上地址只是示意，不是 RK3588 的实际地址。

CPU MMU 和 IOMMU 有相似之处：都能够执行地址转换。但二者服务的访问主体不同，页表和地址空间通常也不同。

## 先确认设备可寻址范围

`dma_addr_t` 保存 DMA API 返回的设备地址。CPU 指针、物理地址或另一个设备获得的 IOVA，不能强制转换后交给当前设备。

局部 C 片段：仅展示 probe 阶段的能力设置，`dev` 已是该 DMA 设备的有效 `struct device *`，32 位只是一个假设硬件规格的例子。

```c
#include <linux/dma-mapping.h>

/* 局部片段：返回值由所在 probe 函数继续传播。 */
int ret = dma_set_mask_and_coherent(dev, DMA_BIT_MASK(32));
if (ret)
    return ret;
```

不能因 CPU 为 64 位就填写 64 位 DMA mask。流式映射与 coherent 分配若有不同寻址限制，可分别使用 `dma_set_mask()`、`dma_set_coherent_mask()`。设备 DMA API 成功建立的映射也不保证任意长度、对齐和 segment 数都符合硬件描述符限制。

## 一致性分配与流式映射

| 方式 | 典型场景 | CPU 地址和设备地址 | 资源释放 |
| --- | --- | --- | --- |
| `dma_alloc_coherent()` | 控制结构、硬件描述符等长期共享区 | 同次调用分别得到 CPU VA 与 DMA 地址 | `dma_free_coherent()`，使用同一设备和大小 |
| `dma_map_single()` | 已有适合 DMA 的连续后端内存 | 输入 CPU 地址，返回设备 DMA 地址 | 成功映射后成对 `dma_unmap_single()` |
| `dma_map_sg()` / `dma_map_sgtable()` | 多段页面组成的缓冲区 | 填写各设备 DMA 段信息 | 对应 SG 解除映射接口 |

局部 C 片段：分配一块控制区并清理；此处没有向硬件提交，因此可立即释放。

```c
#include <linux/dma-mapping.h>

static int allocate_control_area(struct device *dev)
{
    const size_t bytes = 4096;
    dma_addr_t dma_handle;
    void *cpu = dma_alloc_coherent(dev, bytes, &dma_handle, GFP_KERNEL);
    if (!cpu)
        return -ENOMEM;

    /* cpu 给 CPU 使用；dma_handle 供该设备使用。
     * 若实际提交了硬件任务，必须先确认设备不再访问再执行释放。
     */
    dma_free_coherent(dev, bytes, cpu, dma_handle);
    return 0;
}
```

coherent 只说明该接口提供的一致性契约，不能代替描述符发布顺序、任务完成等待或线程互斥。CPU 写完描述符后让设备看到“有效”标记等场景，仍应按设备协议使用 DMA 内存屏障与 MMIO 接口。

## 方向相对设备，CPU 访问需要交接

| DMA API 方向 | 设备对内存做什么 | 示例 |
| --- | --- | --- |
| `DMA_TO_DEVICE` | 从内存读取 | 设备发送已由 CPU 准备的数据 |
| `DMA_FROM_DEVICE` | 向内存写入 | 采集设备写帧 |
| `DMA_BIDIRECTIONAL` | 读和写 | 真正双向访问的缓冲区 |

映射方向必须与实际访问相符，map、sync、unmap 使用一致的设备、大小和方向。`DMA_NONE` 不用于实际传输。DMAEngine 的 `DMA_MEM_TO_DEV` / `DMA_DEV_TO_MEM` 表达传输端点方向，和这里的枚举不属于同一接口。

流程伪代码：一块可 DMA 内存在单次设备读取前后的所有权变化。

```text
CPU 分配并写入数据
→ dma_map_single(dev, cpu, bytes, DMA_TO_DEVICE)
→ 检查 dma_mapping_error(dev, dma_addr)，失败则不提交
→ 用 dma_addr 配置硬件并提交（此时 CPU 不再修改该区）
→ 确认设备读取完成
→ dma_unmap_single(dev, dma_addr, bytes, DMA_TO_DEVICE)
→ CPU 可重新访问并按原分配器释放
```

若长期保留同一流式映射，每次 CPU 重新访问前调用 `dma_sync_single_for_cpu()`，准备再交设备前调用 `dma_sync_single_for_device()`，并遵守具体方向与驱动契约。CPU 与设备不能借同步接口同时无序修改同一内存。一次性 map/unmap 已承担相应转换，不应为“保险”机械叠加额外 flush。

`dma_map_single()` 不能直接接受任意用户指针、栈地址或 `vmalloc()` 的虚拟连续区。对分散页面应通过合适的页面锁定/SG 后端和驱动接口建立映射，不自行使用 `virt_to_phys()` 绕过 DMA API。

## 常见错误与下一步

- 把 DMA 地址当 CPU 指针解引用，或把用户态 `mmap()` 地址当设备地址。
- 忽略 `dma_mapping_error()`、SG 映射条目数、DMA mask 和容量限制。
- 任务尚未结束就 unmap/free；超时后直接释放同样可能产生设备访问已释放内存。
- 混淆缓存可见性、内存顺序、设备完成和 CPU 线程互斥。

接着学习 [DMAEngine 工作流程](/notes/rk3588/03-dma与内存/02-dmaengine工作流程/)、[SG、IOMMU 与 CMA](/notes/rk3588/03-dma与内存/03-scatter-gather-iommu与cma/) 和 [DMA-BUF 共享与生命周期](/notes/rk3588/03-dma与内存/04-dma-buf共享-同步与生命周期/)。

## 自测

- 为什么 DMA 与中断不是互斥方案？
- 同一块内存的 CPU 地址与 `dma_addr_t` 为什么可能不同？
- coherent 内存为什么仍需完成等待及发布顺序？
- 一次 `dma_map_single()` 失败后，哪些操作不能继续？

## 官方参考

- [Linux 6.6 DMA mapping guide](https://www.kernel.org/doc/html/v6.6/core-api/dma-api-howto.html)
- [Linux 6.6 DMA API reference](https://www.kernel.org/doc/html/v6.6/core-api/dma-api.html)
- [Linux 6.6 memory barriers：DMA ordering](https://www.kernel.org/doc/html/v6.6/core-api/wrappers/memory-barriers.html)

[返回 RK3588 学习导航](/notes/rk3588/)
