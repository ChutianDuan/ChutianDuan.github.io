---
title: "内存泄漏与 DMA-BUF 资源监控"
date: 2026-10-23 15:55:10
updated: 2026-10-23 15:55:10
categories:
  - "学习"
  - "RK3588"
  - "06-调试与可靠性"
permalink: /notes/rk3588/06-调试与可靠性/02-内存泄漏与dma-buf资源监控/
series: "RK3588"
series_order: 24
---

## 解决的问题

无人值守设备运行数小时后 OOM、延迟越来越高或 DMA 分配失败时，靠提前留存的趋势和资源账本区分堆泄漏、缓冲区泄漏、队列积压和正常缓存增长。监控要能在故障后远程取证，并限制自身的存储与 CPU 开销。

## 原理：建立四层账本

| 层次 | 记录内容 | 主要问题 |
| --- | --- | --- |
| 业务 | 队列深度/容量、帧龄、任务数、各槽位状态、Context 数 | 积压、未归还、进度停滞 |
| 进程 | RSS、PSS、Anonymous、VmSize、线程和 FD 数 | 堆对象、映射、线程、句柄泄漏 |
| 内核与设备 | MemAvailable、Swap、Slab、CMA、DMA-BUF、OOM、PSI | 内核/驱动资源、连续内存和压力 |
| 远程诊断 | 时间序列、阈值快照、日志限额、远程上报、受控恢复 | 设备失联后仍可定位 |

VmSize 是虚拟地址空间大小，不等于实际占用。RSS 是驻留页总量，共享页可能被多个进程重复统计；PSS 按共享比例分摊，更适合比较多个进程。`/proc/PID/smaps_rollup` 可汇总 RSS/PSS/Anonymous 等信息，访问权限与配置影响可用性。[Linux 6.6 proc说明](https://www.kernel.org/doc/html/v6.6/filesystems/proc.html)

固定负载、缓存预热后仍持续增长值得调查，但 RSS 增长不是泄漏的充分证据：分配器保留页、缓存、工作集扩大都可能导致增长。应同时观察存活对象、资源数量、进度与系统可用内存。

### 视觉链路的特殊资源

```text
V4L2缓冲 → 导出DMA-BUF FD → RGA导入/输出 → RKNN输入/输出 → 后处理
          每步都有各自引用、任务完成条件、归还时机和错误清理
```

需要核对 `new/malloc`、`VIDIOC_EXPBUF` 导出 FD、RGA import handle、RKNN 内存/Context/outputs、异步 fence 以及队列中的帧引用。DMA-BUF 和设备工作内存不一定完整反映在单个进程 RSS 里。

- 进程 FD 数不变也可能泄漏：内核引用、未释放的 import、未完成任务仍可持有缓冲。
- 同一 DMA-BUF 的多个 FD/映射不是多块实际内存；统计总量时应按对象身份去重，不能把所有 fdinfo 的 size 简单相加。
- 关闭 FD 不必然立即释放底层内存：其他设备、任务或映射可能仍持有引用。
- `CmaFree` 降低不等于泄漏；分配失败还可能受碎片、设备寻址、heap 类型和 allocator 约束影响。

资源契约见[DMA-BUF共享、同步与生命周期](/notes/rk3588/03-dma与内存/04-dma-buf共享-同步与生命周期/)，视频池见[实时流水线与缓冲池管理](/notes/rk3588/04-摄像头与ai流水线/05-实时流水线与缓冲池管理/)。

### 无界队列也会耗尽内存

30 FPS 采集、20 FPS 推理，长期每秒积压约 10 帧。640×480 RGB888、无 padding 时每帧 `640 × 480 × 3 = 921600 B`；若每帧独立保存，约增加 8.79 MiB/s，一小时约 30.9 GiB。这是积压，不必是忘记 `free()`。带 stride 或其他格式时用实际分配容量重新计算。

预分配池和固定容量队列让占用可界定，但必须定义满队列行为：实时预览可丢弃尚未被设备引用的旧待处理帧；不能丢仍在 RGA/NPU 访问的槽位。必须完成的任务需流控、有限等待或拒绝接纳。有界队列不能提高模型算力。

## 示例一：目标板采样与异常快照

**类型：Linux 板诊断命令片段。** 将 PID 改为实际业务进程；依内核配置/权限使用，不要求每个接口都存在。本次未在板端执行。预期是固定负载下可比较资源数量与内存趋势，节点不存在应记录为“不支持/未开放”，不能记成零。

```bash
capture_pid=1234
cat /proc/meminfo
cat "/proc/$capture_pid/status"
cat "/proc/$capture_pid/smaps_rollup"
ls "/proc/$capture_pid/fd" | wc -l
ls "/proc/$capture_pid/task" | wc -l
cat /proc/pressure/memory

# 内核按配置提供DMA-BUF统计，目录可能不存在。
ls -l /dev/dma_heap/
ls /sys/kernel/dmabuf/buffers/
# 需要debugfs已挂载、相应配置与权限；本命令不负责挂载。
sudo cat /sys/kernel/debug/dma_buf/bufinfo

# 选择实际感兴趣的DMA-BUF FD，再查看其导出器/大小等字段。
# 实际字段依内核和导出器实现，不要依赖固定行数。
dma_fd=7
cat "/proc/$capture_pid/fdinfo/$dma_fd"

journalctl -k -b --no-pager | rg -i 'oom|out of memory|killed process|cma|iommu|rga|rknpu'
```

精简板上没有 `rg` 时用 `grep -Ei`；实际采集程序用目录遍历统计 FD/线程，避免频繁拉起命令。采样中进程可能退出，FD 也会增删；记录 boot ID、PID 和进程启动标识，遇到进程替换就开始新序列，避免把不同实例接在同一曲线上。`smaps_rollup` 等接口有开销，不宜在高帧率循环逐帧读取。

若服务使用 cgroup v2，先通过 `/proc/PID/cgroup` 找到实际路径，再记录对应组的 `memory.current`、`memory.events`、`memory.stat` 和 `memory.pressure`；`memory.events` 中的 oom/oom_kill 能补充该组视角，不能与全系统事件混用。组内进程集合也应保持可解释。

常规可每 30 秒采样，接近阈值后改成每 5 秒短时采样；这些是示例频率，需要根据业务和成本调整。异常快照至少包含 `/proc` 摘要、FD/线程/缓冲账本、最近日志、队列和模型版本。诊断包也要限额并清理，避免 OOM 前采集器自己制造更多内存或 I/O 压力。

### 业务结构化日志示例

**类型：日志格式示意，不是实际运行结果。** 使用单调时间测本次启动内时延，另留 UTC/带时区时间用于跨设备关联。示例数值只说明字段。

```json
{"event":"resource_sample","boot_id":"example","mono_s":120.0,"capture_fps":30,"infer_fps":20,"frame_age_ms":84,"queue_depth":2,"queue_capacity":2,"buffer_allocated":12,"buffer_in_use":10,"buffer_available":2,"dma_buf_fd_count":18,"rknn_context_count":2,"drops":31,"inflight":2}
```

每个池记录 allocated/acquired/submitted/completed/returned/freed/failure 计数，稳定运行时资源有界且每个状态可解释。可采用不变量：`总槽位 = FREE + FILLING + READY + INFLIGHT + ERROR_WAIT`；停止且设备不再访问后，所有引用应收敛。ERROR_WAIT 不可在未知硬件状态时强行转 FREE。

## 示例二：日志持久化与重启取证

**类型：journald 配置片段。** 参考 systemd 257，目标板先用 `systemctl --version` 核对；大小仅为例子，需按存储容量和写入预算调整。

```ini
# /etc/systemd/journald.conf.d/monitor.conf
[Journal]
Storage=persistent
SystemMaxUse=100M
SystemKeepFree=200M
```

常规监控用限额循环日志加远程上报；异常快照用独立持久化文件；内核 Oops/Panic 可用配置好的 pstore/ramoops。持久化 journal 不代表最后一批记录都已落盘，掉电或内核卡死仍可能丢失尾部。重启后在受支持的平台读取 `/sys/fs/pstore/`；ramoops 依赖可跨复位保留的 RAM，完全断电不保证保留。

上报队列也必须有界，断网时降采样或轮转，避免“为了监控泄漏而产生新的泄漏”。正常趋势记录、预警快照和高开销分析器分开：生产保留低成本统计，ASan/LSan、heaptrack 等用于可控环境复现或诊断版本，不要求所有现场设备长期运行。

## 常见错误与定位顺序

1. 先确认负载相近且已预热，对比数小时内 RSS/PSS/Anonymous、FD、DMA-BUF、槽位和队列趋势。
2. 若堆存活对象持续增长，查 C++ 生命周期；若队列增长，先改背压；若 FD 增长，查每帧导出/导入和异常释放。
3. RSS 稳定而系统可用内存下降时，检查其他进程、Slab、设备缓冲、内核引用及 CMA，不能把问题都归给应用堆。
4. 达阈值时捕获现场并上报；结合 frame_id/提交完成计数找到哪个阶段停止归还。
5. 复现后修复并通过受控 OTA 交付，保留回滚；服务重启是兜底，定时重启不能替代泄漏修复。

内核日志、FD 和 RSS 的单次读数都不是完整账本；看不到某统计接口也不能证明资源为零。不要在仍有设备访存时强制释放缓冲来“降内存”。

## 自测与参考资料

- VmSize、RSS、PSS 分别是什么？DMA-BUF 为什么可能不体现在某一进程 RSS？
- RSS 增长但缓冲数/存活对象稳定，可能有什么解释？FD 稳定能否排除内核引用泄漏？
- 将队列限制为 2，模拟处理 50 ms/帧并持续输入 30 FPS，预期哪些计数变化，哪些保持固定？
- 提交失败、超时、初始化失败和停止仍有任务时，哪些对象可能没有释放？
- 除了“服务重启后恢复”，用什么证据证明资源长期有界？

参考：[Linux 6.6 proc](https://www.kernel.org/doc/html/v6.6/filesystems/proc.html)、[DMA-BUF统计接口](https://www.kernel.org/doc/html/v6.6/driver-api/dma-buf.html#statistics)、[PSI](https://www.kernel.org/doc/html/v6.6/accounting/psi.html)、[cgroup v2内存控制](https://www.kernel.org/doc/html/v6.6/admin-guide/cgroup-v2.html)、[ramoops](https://www.kernel.org/doc/html/v6.6/admin-guide/ramoops.html)、[systemd 257 journald](https://www.freedesktop.org/software/systemd/man/257/journald.conf.html)。本次未在 Linux 板上采样，也未做 DMA-BUF 压力实验。

[返回 RK3588 学习导航](/notes/rk3588/)
