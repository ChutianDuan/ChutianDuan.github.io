---
title: "Scatter-Gather、IOMMU 与 CMA"
date: 2026-10-23 15:57:26
updated: 2026-10-23 15:57:26
categories:
  - "学习"
  - "RK3588"
  - "03-DMA与内存"
permalink: /notes/rk3588/03-dma与内存/03-scatter-gather-iommu与cma/
series: "RK3588"
series_order: 13
---

先读 [DMA 基础与 Linux DMA API](/notes/rk3588/03-dma与内存/01-dma基础与linux-dma-api/)。本文介绍地址映射推导、RK3588 IOMMU 线索与板端实验，并区分 Linux 通用机制和 BSP 实现。

分散的物理页面可以经 Linux DMA API 与 IOMMU 映射到设备可访问的 DMA 地址空间。并非所有 DMA-BUF 都必须经过 IOMMU，也并非所有设备都支持任意 SG；以下连续 IOVA 示例都有明确前提。

## sg_table 究竟是什么？

`sg_table` 是 Linux 用来描述一组分散内存段的数据结构。

简化定义：

```c
struct sg_table {
    struct scatterlist *sgl;
    unsigned int nents;
    unsigned int orig_nents;
};
```

其中：

- `sgl`：Scatter-Gather 链表或数组的起点。
- `orig_nents`：原始 SG 条目数量。
- `nents`：当前映射相关的条目数量，具体含义还需要结合该表的创建及映射 API 理解。

`scatterlist` 条目包含物理页面相关信息，并可保存 DMA 映射后的地址及长度信息。

通过这些接口读取：

```c
sg_page(sg);          // 对应的 struct page
sg_phys(sg);          // 对应的物理地址
sg_dma_address(sg);   // 设备 DMA 地址
sg_dma_len(sg);       // DMA 段长度
```

重点在最后两个：它们应当在 DMA 映射成功后由设备驱动使用，而不能把 `sg_phys()` 直接当成硬件 DMA 地址。

### 一个实际例子

假设申请了 16 KiB DMA-BUF，系统分配了四个不连续的 4 KiB 物理页。

简化例子：假设 IOMMU 的最小映射粒度为 4 KiB，并且设备映射约束允许连续 IOVA。

转换关系可能是：

| 设备 IOVA      | DDR 物理地址 |
| ------------ | -------- |
| `0x40000000` | `0x1000` |
| `0x40001000` | `0x9000` |
| `0x40002000` | `0x3000` |
| `0x40003000` | `0xF000` |

RGA 只需要顺序访问 IOVA，IOMMU 就能将不同的 IOVA 页面翻译成对应的 DDR 物理页面。

不过，实际 DMA 映射是否能够返回一个连续段，还受到 DMA mask、最大段长度、边界约束和 IOMMU 实现的影响。

## IOMMU 如何完成 IOVA → DDR 地址翻译？

这里需要理解两个阶段：

阶段 A：软件建立映射。阶段 B：硬件在 DMA 访问时进行地址翻译。

这两个阶段并不是同时执行的。

### 阶段 A：内核建立映射

假设通过 DMA API 将四个物理页面映射为连续 IOVA。

内核大致进行：

1. 为设备找到或使用对应的 IOMMU domain。
2. 在设备 IOVA 空间分配一段合适的地址区间。
3. 遍历 SG 表，获得相关的物理页面信息。
4. 建立 IOVA → PA 的映射关系。
5. 更新相应页表，并执行必要的 IOMMU 地址翻译缓存维护。
6. 将 DMA 地址写入映射后的 SG 表。

通用 Linux IOMMU DMA 层中，可以研究这些函数：

```text
iommu_dma_map_sg(...)
iommu_map_sg(...)
```

它们涉及 IOVA 分配、SG 映射及映射结果整理。

### 阶段 B：RGA 真正读取数据

这时 IOMMU 的地址翻译由硬件完成，而不是 CPU 每读取一个页面都执行一次系统调用。

假设：

`IOVA = 0x40001080`

并且：

`0x40001000 → 0x9000`

那么页面内偏移为 `0x80`，最终：

`PA = 0x9000 + 0x80 = 0x9080`

这里的转换过程是在 IOMMU 和内存访问通路中完成的。

这也解释了为什么 IOMMU 对零拷贝很有价值：

- 不需要因为物理页分散而在 CPU 中重新整理一整块连续缓冲区。
- 设备可以使用自己的 DMA 地址访问 DDR。
- 不同设备可以有独立的地址空间和访问权限。

但是 IOMMU 不是让内存访问零成本。地址翻译可能带来 TLB miss、页表遍历等开销，实际性能取决于硬件和访问模式。

## RK3588 的 IOMMU 有什么特殊之处？

RK3588 的 IOMMU 并不是简单地由 CPU 共用一个通用 MMU。

RK3588 的多个多媒体与计算单元可以配置各自的 IOMMU 实例，例如 RGA3、视频编解码单元及 NPU。实际是否启用、绑定关系和域配置由设备树及驱动决定。

Linux 的 Rockchip IOMMU 驱动可以在这里找到：

[drivers/iommu/rockchip-iommu.c](https://github.com/torvalds/linux/blob/v6.6/drivers/iommu/rockchip-iommu.c)

该驱动涉及：

- IOMMU domain 管理。
- 页目录和页表维护。
- IOVA 到物理页的映射。
- IOTLB 失效处理。
- IOMMU Page Fault 中断处理。

Rockchip IOMMU 使用两级页表结构，主要涉及：

```text
IOMMU 页目录（DTE）
         ↓
二级页表（PTE）
         ↓
DDR 物理页面
```

对应 RK3588 的实际页表条目格式和物理地址宽度，还需要结合该芯片兼容的 IOMMU 实现分析，不能直接照搬早期 RK3288 的条目编码。

### 板端验证命令

1. 检查内核是否启用了 IOMMU：

```bash
zcat /proc/config.gz | grep -E \
'CONFIG_IOMMU_SUPPORT|CONFIG_IOMMU_API|CONFIG_ROCKCHIP_IOMMU'
```

如果 `/proc/config.gz` 不存在，可以检查 `/boot/config-$(uname -r)`。

2. 查看 IOMMU 初始化日志：

```bash
sudo dmesg | grep -Ei 'iommu|rga|rknn'
```

3. 查看设备树中的 IOMMU 关联：

```bash
find /proc/device-tree -name iommus
```

对找到的属性可以通过 `hexdump` 查看原始内容：

```bash
find /proc/device-tree -name iommus \
    -exec sh -c 'echo "$1"; hexdump -C "$1"' _ {} \;
```

`iommus` 属性是设备树中的 phandle 及参数编码，需要结合对应的设备树节点解释，不能直接把输出当成 DMA 地址。

4. 在目标板对应的内核源码中追踪：

```bash
grep -R -n "dma_buf_map_attachment" drivers/
grep -R -n "dma_map_sgtable" drivers/
grep -R -n "iommu_map_sg" drivers/iommu/
```

查找 RGA 或 RKNN 的具体路径前，应先确认固件使用的内核源码版本及其 Rockchip 补丁，而不是直接假设主线 Linux 与厂商驱动完全相同。

## 视觉链路中的映射成本与实验

可以从三个方面理解。

DMA-BUF 不一定需要物理连续。 如果导入设备及驱动可以通过 SG/IOMMU 访问分散页面，就有机会避免为了连续物理内存而进行额外复制。

零拷贝仍有映射开销。 DMA-BUF 的 attach、map、unmap、IOMMU 映射维护都可能产生开销。对于持续采集和多路并发，预先建立并复用缓冲区映射通常比每帧重新导入更值得考虑，但必须遵循 RGA/RKNN API 的资源管理约定。

RGA 和 NPU 不一定具有相同的 DMA 地址。 即使两个设备引用同一个 DMA-BUF，它们也可能使用不同的 IOMMU domain。不能直接把 RGA 的 `dma_addr_t` 传给 NPU，除非相应驱动接口明确允许。

### 最值得做的三个实验

1. 查看 SG 映射结果：在可控的内核调试环境中记录 `sgt->orig_nents`、`sgt->nents` 和各 DMA 段地址，验证 16 MiB DMA-BUF 最终产生多少个设备 DMA 段。
2. 观察 IOMMU 映射开销：分别测量首次导入缓冲区与复用已导入缓冲区时的延迟，并区分 buffer import、硬件运行和同步等待。
3. 检查 IOMMU Fault：通过内核日志和 tracing 分析非法 IOVA、映射生命周期错误等问题，避免在真实产线任务中盲目修改硬件寄存器。

以上实验需使用可控调试内核和板端环境；只记录观测结果，未在目标板运行前不作性能结论。

下面只展示“使用 DMA heap 分配且设备通过 IOMMU 访问”的一种典型路径，其他 exporter、无 IOMMU 或直通模式不必经过全部步骤：

```text
DMA heap 分配 DDR 页面
         ↓
DMA-BUF 封装共享对象
         ↓
sg_table 描述内存段
         ↓
dma_buf_attach() 绑定设备
         ↓
dma_buf_map_attachment_unlocked()
         ↓
DMA API / IOMMU 建立设备映射
         ↓
获得设备可访问的 DMA 地址
         ↓
RGA / NPU 发起 DMA 读写
         ↓
IOMMU 硬件翻译 IOVA → PA
         ↓
DDR 完成实际数据访问
```

对应关系是：

`sg_table` 描述内存段，DMA API 建立设备可访问的映射，IOMMU 在硬件访问期间完成地址翻译，真正存放数据的仍然是 DDR。

## 物理连续、虚拟连续与 CMA

| “连续”指什么 | 谁观察到 | 能否据此推断另外两种连续 |
| --- | --- | --- |
| CPU VA 连续 | CPU 指针逐字节访问 | 不能，后端物理页可分散 |
| PA 连续 | DDR 物理地址区间 | 不能替代设备 DMA mask、映射及偏移判断 |
| DMA/IOVA 连续 | 某个设备的 DMA 地址区间 | 不能证明 PA 连续，也不保证另一设备地址相同 |

CMA（Contiguous Memory Allocator）为需要物理连续页面的设备保留可在条件允许时供可迁移页面使用的区域，再在分配时尝试整理连续页。CMA 是分配机制；IOMMU 是设备地址转换机制；DMA-BUF 是共享对象机制，三者不能互换。

是否必须用 CMA，取决于硬件能否处理 SG、是否有 IOMMU、驱动内存后端和导入接口约束。主线 `system` DMA heap 可提供分散页面后端；CMA 类型 heap 提供物理连续后端，但具体节点名、可用容量、可缓存属性和额外限制需看本机实现。BSP 可能另有 DMA32、uncached 等私有 heap，不能从名字臆测契约。

局部板端命令：只读检查，是否存在这些接口取决于内核配置。

```bash
ls -l /dev/dma_heap/
rg 'CmaTotal|CmaFree' /proc/meminfo
cat /proc/cmdline
```

`CmaFree` 不是“下一次一定能分配这么大的连续块”的承诺，也不是所有 DMA-BUF 的剩余容量。分配失败还可能与碎片、不可迁移页、DMA 寻址限制、页对齐、单次申请大小和仍被外部设备引用的内存有关。先减少缓冲数量/尺寸并检查引用是否释放，再评估是否需要调整 CMA；调整预留会改变系统可用内存，不能无证据地持续加大。

## SG 映射计数和使用约束

`dma_map_sg()` 可能合并条目。硬件描述符应读取映射后的 DMA 段；解除映射则按 API 使用原始条目数。`dma_map_sgtable()` 用 `orig_nents` 描述输入，在成功时更新映射信息；使用 `for_each_sgtable_dma_sg()` 遍历的是可交给设备的 DMA 段。

`dma_buf_map_attachment_unlocked()` 返回的表已经属于导入设备地址空间，不能再对它调用一遍 `dma_map_sg()`。即使有 IOMMU，也不能无条件只把第一段地址和整块容量交给设备；必须检查段数、每段长度、硬件 SG 能力和边界约束。完整导入示例见 [DMA-BUF 共享、同步与生命周期](/notes/rk3588/03-dma与内存/04-dma-buf共享-同步与生命周期/)。

## 自测

- 四个分散物理页为什么有可能表现为连续 IOVA？
- 为什么从第一段 DMA 地址不能推断整块缓冲区都连续？
- CMA、DMA heap、DMA-BUF、IOMMU 分别负责什么？
- 同一份 DMA-BUF 导入两个设备后，为什么不能互传 dma_addr_t？

## 官方参考

- [Linux 6.6 DMA API：SG 映射](https://www.kernel.org/doc/html/v6.6/core-api/dma-api.html)
- [Linux 6.6 DMA-BUF](https://www.kernel.org/doc/html/v6.6/driver-api/dma-buf.html)
- [DMA-BUF heaps 官方说明](https://docs.kernel.org/userspace-api/dma-buf-heaps.html)
- [Linux 6.6 CMA 实现](https://github.com/torvalds/linux/blob/v6.6/mm/cma.c)
- [Linux 6.6 Rockchip IOMMU 实现](https://github.com/torvalds/linux/blob/v6.6/drivers/iommu/rockchip-iommu.c)

[返回 RK3588 学习导航](/notes/rk3588/)
