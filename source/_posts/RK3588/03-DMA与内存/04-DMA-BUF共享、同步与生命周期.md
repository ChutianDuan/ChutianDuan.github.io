---
title: "DMA-BUF 共享、同步与生命周期"
date: 2026-10-23 15:57:26
updated: 2026-10-23 15:57:26
categories:
  - "学习"
  - "RK3588"
  - "03-DMA与内存"
permalink: /notes/rk3588/03-dma与内存/04-dma-buf共享-同步与生命周期/
series: "RK3588"
series_order: 14
---

适用于 Linux 跨设备图像缓冲区。用户态关注 FD、布局和访问权；内核 importer 示例以 Linux 6.6 的锁约定为准。SG/IOMMU 细节见 [Scatter-Gather、IOMMU 与 CMA](/notes/rk3588/03-dma与内存/03-scatter-gather-iommu与cma/)。

## DMA-BUF：把同一块图像内存交给不同设备

### DMA-BUF FD、CPU 地址、DMA 地址分别是什么

DMA-BUF 是 Linux 的跨设备缓冲区共享机制。导出方管理缓冲区，导入方取得引用，并通过自己的驱动建立 DMA 映射。FD 引用缓冲区对象，本身不携带图像内容，也不是物理地址；不同设备使用的 DMA 地址可能不同。[Linux DMA-BUF 文档](https://docs.kernel.org/driver-api/dma-buf.html)

```text
                         同一份底层图像内存
                                │
                      DMA-BUF 对象及其 FD
                         ┌──────┴──────┐
                     RGA 驱动       NPU 驱动
                         │             │
                     RGA 读取       NPU 读取
```

需要分别保存三个层次的信息：

| 层次 | 示例 | 作用 |
| --- | --- | --- |
| 内存身份 | `dma_fd`、V4L2 `index` | 找到哪块内存、属于哪个池 |
| 图像布局 | 格式、宽高、stride、plane、offset | 解释内存里的数据 |
| 访问状态 | 当前持有者、frame ID、完成 fence | 决定谁现在可以访问 |

**只有 FD 没有图像布局，设备无法正确解释图像；只有 FD 没有完成同步，设备可能读到半帧数据。**

“零拷贝”在本笔记中指避免额外的 CPU 整帧复制。例如 RGA 读取 NV12 缓冲区 A 并写出 RGB 缓冲区 B，仍然会读写 DDR，也仍然需要 A、B 两块不同用途的内存。

### V4L2 导出与导入的方向

| 模式 | 内存由谁分配 | V4L2 操作 | 常见用途 |
| --- | --- | --- | --- |
| V4L2 作为导出方 | V4L2 驱动 | `REQBUFS(MMAP)`，随后 `EXPBUF` | 摄像头图像交给 RGA |
| V4L2 作为导入方 | 外部分配器 | `REQBUFS(DMABUF)`，`QBUF` 时传 FD | 外部共享池交给采集或编解码设备 |

`VIDIOC_EXPBUF` 是 MMAP 缓冲区的扩展操作。单平面 API 的 `plane` 为 0；多平面 API 应对每个内存平面分别导出，保存返回的 FD，并在不用时关闭。[V4L2 导出 DMA-BUF](https://docs.kernel.org/userspace-api/media/v4l/vidioc-expbuf.html)

`V4L2_MEMORY_DMABUF` 表示 V4L2 导入已有 DMA-BUF；此时 `REQBUFS` 建立队列槽位，不直接分配图像内存。单平面 `QBUF` 使用 `buf.m.fd`，多平面使用 `planes[p].m.fd`。[V4L2 导入 DMA-BUF](https://docs.kernel.org/userspace-api/media/v4l/dmabuf.html)

初学时建议先采用“V4L2 分配并导出”的路径，减少同时调试内存分配器和摄像头驱动的变量。

固定池初始化后，一般按 `index/plane` 导出一次并缓存 FD；每帧通过 `DQBUF` 得到的 `index` 查表，不需要反复导出。

**注意事项：**

- NV12 的 Y、UV 两个颜色平面不必对应两个独立 DMA-BUF；确认当前使用的是 NV12 还是 NV12M，以及驱动返回的 `num_planes`。
- `index` 是当前 V4L2 队列里的槽位编号，不能当作全局内存编号；输入池和输出池的相同 `index` 没有天然关系。
- 多平面缓冲区不能只导出第一平面，再假定其余平面紧跟在第一块内存后面。
- `mmap()` 地址或普通 `malloc()` 指针不能强制转换成 FD 或物理地址使用。
- 导入成功也不代表像素布局正确；仍要核对长度、偏移、stride 和格式。
- 导入兼容性受分配器、设备寻址能力、IOMMU、缓存属性及 SDK 版本影响。

DMA heap 可以为用户态分配 DMA-BUF，但 heap 的名字和属性依平台而异。主线的 `system` heap 与 CMA 类型 heap 对连续性的保证不同；在 RK3588 BSP 上以实际节点和驱动要求为准。[DMA-BUF heap](https://docs.kernel.org/userspace-api/dma-buf-heaps.html)

## 内核示例的锁与所有权边界

Linux 6.6 中，直接调用 `dma_buf_map_attachment()`、`dma_buf_unmap_attachment()` 要持有 DMA-BUF reservation lock；下面选用的 `_unlocked` 包装用于调用方未持有该锁的情形。不要在已经持锁时又套用包装接口造成递归锁问题。用户态 ioctl 与这些内核函数不是同一层 API。[Linux 6.6 DMA-BUF locking convention](https://www.kernel.org/doc/html/v6.6/driver-api/dma-buf.html#dma-buf-locking-convention)

`dma_buf_get()` 持有对象引用，`attach()` 把导入设备关联进来，`map_attachment` 取得该设备的 DMA 映射。它们都不表示生产者已完成写入、当前获得排他访问权、图像格式已匹配或任务已开始执行。真实 importer 必须与使用的隐式/显式同步模型配套。

## dma_buf_map_attachment_unlocked() 做了什么？

以下采用 Linux 6.6 的 unlocked 包装接口，供尚未持有 reservation lock 的 importer 使用。接口内部完成必要的锁操作；`dma_buf_attach()` / `detach()` 等调用同样应遵守该版本锁约定。旧 BSP 不可仅替换函数名，需核对对应内核。下面是局部流程示意，省略错误处理；后续 importer 局部函数给出错误检查和回滚：

```c
// 1. 根据 FD 获取 DMA-BUF
struct dma_buf *dmabuf = dma_buf_get(fd);

// 2. 将设备附着到缓冲区
struct dma_buf_attachment *attach =
    dma_buf_attach(dmabuf, dev);

// 3. 为这个设备建立 DMA 映射
struct sg_table *sgt =
    dma_buf_map_attachment_unlocked(attach, DMA_TO_DEVICE);
```

这里 `dev` 必须是真实的 `struct device`，而不是任意指定一个设备名称。

映射期间，DMA-BUF 框架会调用 exporter 的 `map_dma_buf` 操作。导出方负责提供适合该设备的映射结果，并可能借助 `dma_map_sgtable()` 等 DMA API 完成映射。具体步骤依赖 exporter 的实现。

概念上可以理解为：

```text
dma_buf_map_attachment_unlocked()
           ↓
DMA-BUF exporter 的 map_dma_buf 回调
           ↓
获得后端内存的 SG 描述
           ↓
为导入设备执行 DMA 映射
           ↓
可能进入 IOMMU DMA 映射层
           ↓
分配 IOVA + 建立 IOVA → PA 映射
           ↓
返回已经包含 DMA 地址信息的 sg_table
```

### 一个非常重要的区别

`dma_buf_map_attachment_unlocked()` 返回的 SG 表已经被映射到对应设备的 DMA 地址空间。

所以导入驱动正常情况下直接读取：

```c
dma_addr_t addr = sg_dma_address(sgt->sgl);
```

不需要再自行执行一次 `dma_map_sg()`。

重复映射可能导致错误的设备地址、资源泄漏或缓存同步问题。

还有一点：同一个 DMA-BUF 分别附着到 RGA 和 NPU，两个设备可以获得不同的 DMA 地址，因为它们可能处在不同的 IOMMU domain 中。

## Linux 6.6 importer 局部示例

下面给出 Linux 6.6 的内核局部函数，仅导入、遍历和释放映射，未向硬件提交。

代码类型：内核局部函数，不是完整可加载驱动。真实提交必须处理生产者依赖、设备完成、fence、异步错误和设备生命周期；本例没有硬件任务，所以遍历后可立即 unmap。

```c
#include <linux/dma-buf.h>
#include <linux/dma-mapping.h>
#include <linux/scatterlist.h>

static int use_dmabuf(int fd, struct device *dev)
{
    struct dma_buf *dmabuf;
    struct dma_buf_attachment *attach;
    struct sg_table *sgt;
    struct scatterlist *sg;
    int i, ret = 0;

    dmabuf = dma_buf_get(fd);
    if (IS_ERR(dmabuf))
        return PTR_ERR(dmabuf);

    attach = dma_buf_attach(dmabuf, dev);
    if (IS_ERR(attach)) {
        ret = PTR_ERR(attach);
        goto put_buf;
    }

    sgt = dma_buf_map_attachment_unlocked(
        attach, DMA_TO_DEVICE);

    if (IS_ERR(sgt)) {
        ret = PTR_ERR(sgt);
        goto detach;
    }

    // 映射后，设备 DMA 地址已经可以读取
    for_each_sgtable_dma_sg(sgt, sg, i) {
        dma_addr_t dma_addr = sg_dma_address(sg);
        unsigned int dma_len = sg_dma_len(sg);

        dev_info(dev, "DMA addr=%pad len=%u\n",
                 &dma_addr, dma_len);
    }

    /*
     * 真正硬件提交时：
     * 1. 按设备能力组织 DMA 段
     * 2. 配置硬件描述符或寄存器
     * 3. 提交任务并等待完成
     *
     * 注意：
     * 不能假定设备只需要第一个 SG 地址。
     */

    dma_buf_unmap_attachment_unlocked(
        attach, sgt, DMA_TO_DEVICE);

detach:
    dma_buf_detach(dmabuf, attach);
put_buf:
    dma_buf_put(dmabuf);
    return ret;
}
```

上面循环所用的 `for_each_sgtable_dma_sg()` 适用于提供该宏的内核版本。更早的内核可能需要根据映射条目数量使用其他 SG 遍历方式。

映射结果中的这三个动作分别表示：

```c
struct sg_table *sgt =
    dma_buf_map_attachment_unlocked(attach, DMA_TO_DEVICE);

dma_addr_t addr = sg_dma_address(sgt->sgl);

unsigned int len = sg_dma_len(sgt->sgl);
```

它们分别代表：

1. 获得设备可用的 DMA 映射。
2. 获取第一个 DMA 段的地址。
3. 获取第一个 DMA 段长度。

如果映射结果有多个 DMA 段，就必须按照设备的 Scatter-Gather 能力处理全部段。不能直接假定第一个地址之后的整块缓冲区连续。

另外，`DMA_TO_DEVICE` 是 DMA 传输方向，不是单纯的内存访问权限标志：

- `DMA_TO_DEVICE`：设备从内存读取。
- `DMA_FROM_DEVICE`：设备向内存写入。
- `DMA_BIDIRECTIONAL`：双向传输。

映射必须在设备停止使用之后才能解除。实际驱动还应处理 DMA fence、异步任务、错误恢复和设备生命周期。

## 三种机制不能互相替代

| 机制 | 回答的问题 | 不提供的保证 |
| --- | --- | --- |
| DMA-BUF | 多个设备如何引用同一份内存 | 不凭 FD 自动完成整个流水线同步 |
| Fence / 完成等待 | 某个设备任务何时结束 | 不代替应用的缓冲区状态管理 |
| CPU Cache Sync | CPU 映射访问的数据如何与设备一致 | 不代替设备任务等待和互斥 |

内核 `dma_fence` 描述异步完成事件，用户态常通过 `sync_file` FD 携带它。一个任务产生的 release/out fence，可以成为后一个任务的 acquire/in fence；这与保存图像的 DMA-BUF FD 是两类不同的 FD。[Linux Sync File API](https://docs.kernel.org/driver-api/sync_file.html)

```text
RGA 提交成功 → RGA 仍可能运行 → 完成 fence 触发 → 下游读取输出
                   │
                   └─ 此时不能提前 QBUF 输入，也不能覆盖输出
```

隐式同步由相关驱动将依赖记录在共享缓冲区的 reservation 对象中并遵守这些依赖；显式同步由调用方传递、等待 fence。使用什么方式取决于具体驱动和接口，不能因为两边都支持 DMA-BUF，就假设整条链路天然同步。

## CPU 访问为什么还要 Cache 同步

非一致性访问下，CPU 写入可能尚未成为设备可见的数据；设备写入后，CPU 也可能还缓存着旧内容。是否需要具体的 clean/invalidate，由分配器和驱动负责实现，应用应遵守访问接口，而不是自行猜测缓存行为。

对于通过 DMA-BUF FD `mmap()` 得到的 CPU 映射，用 `DMA_BUF_IOCTL_SYNC` 的 START/END 包围 CPU 访问，READ/WRITE 描述 **CPU** 的访问方向。START、END 使用相同方向；调用遇到 `EINTR` 或 `EAGAIN` 应重试。[Linux DMA-BUF CPU 访问要求](https://docs.kernel.org/driver-api/dma-buf.html)

```c
#include <errno.h>
#include <stdint.h>
#include <linux/dma-buf.h>
#include <sys/ioctl.h>

static int sync_cpu_access(int dma_fd, uint64_t flags)
{
    struct dma_buf_sync sync = { .flags = flags };
    int ret;
    do {
        ret = ioctl(dma_fd, DMA_BUF_IOCTL_SYNC, &sync);
    } while (ret == -1 && (errno == EINTR || errno == EAGAIN));
    return ret;
}
```

CPU 读取的顺序是：

```text
确认设备已写完，并取得该缓冲区访问权
    → START | READ
    → CPU 读取 mmap 地址
    → END | READ
    → 允许后续设备使用
```

CPU 修改图像时，使用 WRITE；既读又写使用 RW。即使处理函数中途失败，只要 START 成功，也要沿清理路径尝试 END，并处理 END 失败。

`DMA_BUF_IOCTL_SYNC` 只保证缓存一致性，不阻止其他进程或设备并发访问；必须先处理设备完成依赖，并在 END 后再提交后续工作。[Linux 6.6 DMA-BUF UAPI 契约](https://github.com/torvalds/linux/blob/v6.6/include/uapi/linux/dma-buf.h)

**注意事项：**

- `volatile`、CPU 内存屏障、`sleep()`、`msync()` 都不能替代上述设备访问与 Cache 协议。
- “调用一次 START 就说明 RGA 完成”是错误推断；即使某些导出方会等待部分隐式 fence，也不能据此代替整条链路的明确完成判断。
- 对于纯 V4L2 → RGA → NPU 的设备链路，CPU 不读写中间像素时，不必每帧额外制造 CPU 访问区间。
- 经 V4L2 视频节点进行 MMAP 的访问，也要遵守 V4L2 的 QBUF/DQBUF 所有权；不要机械地把 DMA-BUF FD 映射的示例套到所有映射接口上。
- 调试阶段把图像保存成文件，会引入 CPU 读取与缓存同步、磁盘 I/O，性能测量时应区分该开销。

## 完整示例：DMA heap 分配、映射与 CPU 写入

**代码块标识：`dma-heap-cpu-write-c`。** 下面是完整 Linux 用户态 C 程序，仅分配 4 KiB、取得 CPU 映射、在 START/END WRITE 区间写入固定字节并释放。它没有启动任何 DMA 设备，不能据此证明 RK3588 的 RGA/NPU 导入兼容性或零拷贝性能。

将代码保存为临时目录中的 `heap_cpu_write.c`，在具备 Linux UAPI 头文件的环境编译；本机若是 macOS，需在 Linux 构建环境或板端编译。运行参数必须使用板上实际枚举到的 heap 节点，不把 `/dev/dma_heap/system` 当作所有 BSP 的保证。

```c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/dma-buf.h>
#include <linux/dma-heap.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

static int cpu_sync(int fd, uint64_t flags)
{
    struct dma_buf_sync sync = { .flags = flags };
    int ret;
    do {
        ret = ioctl(fd, DMA_BUF_IOCTL_SYNC, &sync);
    } while (ret == -1 && (errno == EINTR || errno == EAGAIN));
    return ret;
}

int main(int argc, char **argv)
{
    const size_t bytes = 4096;
    int heap_fd = -1, dma_fd = -1, active = 0;
    int result = EXIT_FAILURE;
    void *cpu = MAP_FAILED;
    struct dma_heap_allocation_data req = {
        .len = bytes,
        .fd_flags = O_RDWR | O_CLOEXEC,
        .heap_flags = 0
    };
    if (argc != 2) {
        fprintf(stderr, "usage: %s /dev/dma_heap/ACTUAL_HEAP\n", argv[0]);
        return EXIT_FAILURE;
    }
    heap_fd = open(argv[1], O_RDWR | O_CLOEXEC);
    if (heap_fd < 0) { perror("open heap"); goto out; }
    if (ioctl(heap_fd, DMA_HEAP_IOCTL_ALLOC, &req) < 0) {
        perror("DMA_HEAP_IOCTL_ALLOC"); goto out;
    }
    dma_fd = (int)req.fd;
    cpu = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_SHARED, dma_fd, 0);
    if (cpu == MAP_FAILED) { perror("mmap"); goto out; }
    if (cpu_sync(dma_fd, DMA_BUF_SYNC_START | DMA_BUF_SYNC_WRITE) < 0) {
        perror("START WRITE"); goto out;
    }
    active = 1;
    memset(cpu, 0x5a, bytes);
    if (cpu_sync(dma_fd, DMA_BUF_SYNC_END | DMA_BUF_SYNC_WRITE) < 0) {
        perror("END WRITE"); goto out;
    }
    active = 0;
    printf("wrote %zu bytes in CPU access interval\n", bytes);
    result = EXIT_SUCCESS;
out:
    if (active && cpu_sync(dma_fd, DMA_BUF_SYNC_END | DMA_BUF_SYNC_WRITE) < 0)
        perror("cleanup END WRITE");
    if (cpu != MAP_FAILED && munmap(cpu, bytes) < 0) {
        perror("munmap"); result = EXIT_FAILURE;
    }
    if (dma_fd >= 0 && close(dma_fd) < 0) {
        perror("close DMA-BUF"); result = EXIT_FAILURE;
    }
    if (heap_fd >= 0 && close(heap_fd) < 0) {
        perror("close heap"); result = EXIT_FAILURE;
    }
    return result;
}
```

板端编译与运行示例（不要求 root，是否有权限取决于节点策略）：

```bash
cc -std=c11 -Wall -Wextra -Werror heap_cpu_write.c -o heap_cpu_write
ls -l /dev/dma_heap/
./heap_cpu_write /dev/dma_heap/system
```

若 START 不支持或失败，示例直接报错，不绕过同步契约。CPU 读取设备产出的数据应先确认设备完成，再改用 READ；读改写用 RW。START 成功后即使处理出错，也要经过 END 清理，不能把失败帧继续发布到后续设备。

`O_CLOEXEC` 防止 exec 时意外继承 FD。关闭一个 FD 只是释放该描述符的引用；仍存在导入者、映射或其他 FD 时，对象可以继续存活。FD、CPU 映射、设备 attachment、RGA handle 和 RKNN 包装对象应分别记账，防止重复释放或遗漏。

## 共享对象的生命周期检查

```text
分配/取得 DMA-BUF → 导出/保留 FD → 按设备导入并缓存映射
→ 每帧：等待上游完成 → 当前设备访问 → 确认完成 → 移交下一使用者
→ 停止投递 → 收敛全部在途访问 → 解除各设备导入
→ 解除 CPU 映射、关闭自己拥有的 FD → 按分配器规则释放
```

最后消费者不止一个时，需要等待所有消费者。重复使用同一池时不要每帧重新导出、导入；失败与退出路径也必须释放已经成功取得的那部分资源。具体视觉流水线见 [实时流水线与缓冲池管理](/notes/rk3588/04-摄像头与ai流水线/05-实时流水线与缓冲池管理/)。

## 自测

- V4L2 导入与导出 DMA-BUF 分别使用什么接口？
- FD、图像布局、fence 和 CPU 映射各自表达什么？
- 为什么 START/END 不能阻止另一个设备并发写入？
- Linux 6.6 的 map/unmap 与 _unlocked 包装对锁有什么不同要求？
- 超时或退出时，怎样确认缓冲区已经可以释放？

## 官方参考

- [Linux 6.6 DMA-BUF 与同步](https://www.kernel.org/doc/html/v6.6/driver-api/dma-buf.html)
- [Linux 6.6 DMA-BUF UAPI](https://github.com/torvalds/linux/blob/v6.6/include/uapi/linux/dma-buf.h)
- [Linux 6.6 DMA heap UAPI](https://github.com/torvalds/linux/blob/v6.6/include/uapi/linux/dma-heap.h)
- [DMA heap 官方说明](https://docs.kernel.org/userspace-api/dma-buf-heaps.html)
- [V4L2 EXPBUF](https://docs.kernel.org/userspace-api/media/v4l/vidioc-expbuf.html)
- [V4L2 DMA-BUF 导入](https://docs.kernel.org/userspace-api/media/v4l/dmabuf.html)
- [Linux Sync File API](https://docs.kernel.org/driver-api/sync_file.html)

[返回 RK3588 学习导航](/notes/rk3588/)
