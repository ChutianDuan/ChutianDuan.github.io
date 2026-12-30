---
title: "从 task_struct 看 fork、线程共享与上下文切换"
date: 2026-12-22 14:33:44
updated: 2026-12-22 14:33:44
categories:
  - "学习"
  - "Linux 网络编程与高性能服务器开发"
permalink: /notes/linux网络编程与高性能服务器开发/09-task_struct/
series: "Linux 网络编程与高性能服务器开发"
series_order: 9
---

子进程把全局变量 `x` 从 1 改成 2，为什么父进程读到的还是 1？换成工作线程写入，主线程为什么又能读到新值？如果时钟中断打断了工作线程，CPU 怎么知道从哪里继续？

读 `task_struct` 时，先分清两件事。

- **哪些数据能一起改？** 沿着 `task->mm` 看虚拟地址如何映射到内存，沿着 `task->files` 看文件描述符指向哪个文件对象。
- **接下来从哪里执行？** 看这个任务自己的内核栈、异常现场 `pt_regs` 和 `thread.cpu_context`。即使两个线程共享同一份数据，也各有自己的执行进度。

下文以 Linux 6.6、ARM64（AArch64）和 glibc 的 POSIX 线程实现 NPTL 为例。寄存器和汇编路径按普通 EL0 用户态、EL1 内核态说明。

## 一、一个线程对应一个 task_struct

Linux 调度器每次选中的是一个任务。普通用户进程有几个线程，内核就为它们维护几个 `task_struct`。内核代码用 `current` 获取当前 CPU 对应的任务指针。下面摘出 `task_struct` 的部分字段，按用途重新排列。

```c
struct task_struct {
    unsigned int __state;             // 运行、等待等调度状态
    int on_rq;                        // 在运行队列中的状态
    int on_cpu;                       // 是否占用 CPU（SMP 配置）
    int exit_state;                   // 退出与回收状态
    pid_t pid, tgid;                  // 任务 ID、线程组 ID
    char comm[TASK_COMM_LEN];         // 任务名
    struct task_struct *group_leader; // 线程组组长
    struct task_struct *real_parent;  // 父任务

    int prio;                         // 调度优先级
    unsigned int policy;              // 调度策略
    struct sched_entity se;           // 公平调度类的调度实体

    struct mm_struct *mm, *active_mm;
    struct files_struct *files;       // 文件描述符表
    struct fs_struct *fs;             // 当前目录、根目录等
    struct signal_struct *signal;     // 线程组共享的信号等信息
    struct sighand_struct *sighand;   // 信号处置方式

    void *stack;                      // 任务的内核栈基址
    struct thread_struct thread;      // 架构相关的执行上下文
    // ...
};
```

假设主线程 A 创建工作线程 B，随后 A 又调用 `fork()` 创建子进程 C。先看它们的身份和资源指向。

| 任务 | TID | TGID | `group_leader` | `mm` | `files` | 内核栈 |
| --- | --- | --- | --- | --- | --- | --- |
| 主线程 A | 1000 | 1000 | A | M1 | F1 | 栈 A |
| 工作线程 B | 1001 | 1000 | A | M1 | F1 | 栈 B |
| 子进程的首个线程 C | 2000 | 2000 | C | M2 | F2 | 栈 C |

A、B 有各自的 `task_struct`，它们的 `mm` 指针指向**同一个地址空间 M1**。C 有独立的 M2，但 M1 和 M2 中的某些地址仍可能映射到同一物理页。

### TID、TGID 和 PGID 各管什么？

| 标识 | 含义 | 在 Linux 中查询自身 |
| --- | --- | --- |
| TID | 标识一个线程，对应上表的 `pid` | `gettid()` |
| TGID | 标识一个线程组，即用户通常说的进程 PID | `getpid()` |
| PGID | 标识一个进程组，用于作业控制 | `getpgrp()` |
| SID | 标识一个会话，可以包含多个进程组 | `getsid(0)` |

例子中的编号以初始 PID 命名空间为准。任务退出且编号释放后，内核可以复用该编号。线程组组长满足 `pid == tgid`。在嵌套的 PID 命名空间中，用户态看到的编号可能与内核字段不同。`pthread_t` 是线程库的句柄，不能直接当作 Linux TID。

例如，交互式 Shell 开启作业控制后，通常将 `cat data.txt | grep hello | sort` 放进同一个进程组。三个进程各有自己的 TGID，但共用一个 PGID。按下 `Ctrl+C` 时，终端向前台进程组发送 `SIGINT`。

## 二、fork() 和 pthread_create() 创建时分别做了什么？

两条路径都要创建一个可以独立调度的任务。Linux 的 [`kernel_clone()` 和 `copy_process()`](https://github.com/torvalds/linux/blob/v6.6/kernel/fork.c) 会为它准备 `task_struct`、内核栈和初始寄存器现场，并根据创建标志决定哪些对象可以共享。新任务由 `wake_up_new_task()` 放入运行队列，谁先执行由调度器决定。

| 创建时观察的对象 | `fork()` | `pthread_create()` |
| --- | --- | --- |
| 身份 | 新建线程组，子进程的首个线程满足 TID = TGID | 新 TID，加入调用者的线程组 |
| 地址空间 | 新建 `mm_struct` 和独立的用户页表，普通私有页通常先共享物理页 | 共享原有 `mm_struct` 和用户页表 |
| 用户栈 | 继承调用线程的栈内容和栈指针，普通栈页遵循写时复制 | 在同一地址空间内使用单独的用户栈，另有自己的线程局部存储（TLS） |
| 内核栈和寄存器 | 新建内核栈，初始化子任务的寄存器现场 | 新建内核栈，设置新线程的栈指针和 TLS 等 |
| `files` 和 `fs` | 复制描述符表和文件系统上下文 | 共享描述符表、当前目录等 |
| 信号 | 独立的 `signal` 和 `sighand`，继承信号处置方式 | 共享 `signal` 和 `sighand` |
| 用户代码从哪里继续 | 父子都从 `fork()` 返回，父进程得到子进程 PID，子进程得到 0 | 创建者成功时得到返回值 0 和线程句柄，新线程由线程库调用 `start_routine(arg)` |

两种方式创建的新任务都从创建者复制信号屏蔽字，之后各自维护。

**多线程进程调用 `fork()` 要特别小心。** 根据 [`fork(2)`](https://man7.org/linux/man-pages/man2/fork.2.html)，子进程起初只有调用线程的副本。其他线程持有的互斥锁可能仍显示为已加锁，持锁线程却不在子进程中。因此这种子进程在 `execve()` 前只能调用异步信号安全的函数。

### 从共享标志读懂内核分支

[glibc 创建线程](https://codebrowser.dev/glibc/glibc/nptl/pthread_create.c.html) 时，会经由 `clone3()` 或 `clone()` 传入一组标志。其中 `CLONE_THREAD` 指定加入同一线程组，`CLONE_VM`、`CLONE_FILES`、`CLONE_FS`、`CLONE_SIGHAND` 分别控制地址空间、描述符表、文件系统上下文和信号处置表的共享。

以 [`copy_mm()`](https://github.com/torvalds/linux/blob/v6.6/kernel/fork.c#L1708-L1744) 为例，忽略错误处理和内核线程后，可以把逻辑写成下面的伪代码。

```text
有 CLONE_VM    → 增加原 mm 的引用计数，new->mm = current->mm
无 CLONE_VM    → 调用 dup_mm()，为新任务建立独立的 mm
```

`mm_struct` 描述虚拟地址空间，包含虚拟内存区域（VMA）、页表根和内存统计等信息。**`fork()` 成功时，两个 `mm_struct` 已经分开。写时复制延后的是私有数据页的复制。**

## 三、写入同一个地址，谁能看到新值？

假设全局变量 `int x = 1;` 所在的普通私有匿名页已经驻留内存，且允许写入。用 V 表示 `&x` 的虚拟地址，用 P、Q 表示物理页。

### 1. fork() 后，子进程先写 x = 2

```text
fork 前
    父 M1[V] ──可写──→ P (x = 1)

fork 后，尚未写入
    父 M1[V] ──只读──┐
                     ├→ P (x = 1)
    子 M2[V] ──只读──┘

子进程写入后
    父 M1[V] ──只读──→ P (x = 1)
    子 M2[V] ──可写──→ Q (x = 2)
```

这里的“只读”指页表项（PTE）暂时撤销了写权限。VMA 仍然允许写入。这两层权限的区别，正是内核能够处理写时复制（Copy-on-Write，COW）的关键。

1. **创建映射。** `fork()` 时，内核对这类私有页的父子页表项都做写保护。双方读取时仍能访问 P。
2. **触发异常。** 子进程执行写指令，CPU 发现页表项不可写，触发同步的写保护异常。此时 P 的内容还没变。
3. **处理缺页。** 内核确认这次写入合法。若 P 仍被父子共享，就分配 Q，复制这一页的内容，把子进程对应的页表项改为指向 Q 并允许写入。
4. **重试指令。** 返回用户态后，CPU 重新执行写指令，把 Q 中的 `x` 改成 2。父进程读取 P 中的 `x`，仍得到 1。

父进程先写时同理。如果子进程已经写过或退出，父进程再写 P 时仍可能触发写保护异常。内核确认匿名页可安全独占后，可以直接恢复写权限，省去一次复制。**一次写保护异常不一定对应一次物理页复制。**

### 2. pthread_create() 后，工作线程写 x = 3

重新从 `x = 1` 开始。这次只创建工作线程 B，不调用 `fork()`。

```text
主线程 A ──┐
           ├→ 同一个 M1[V] ──→ P (x 从 1 变为 3)
工作线程 B ┘
```

[`pthread_create()`](https://man7.org/linux/man-pages/man3/pthread_create.3.html) 没有给全局变量建立第二套映射。B 修改 `x` 并退出。A 等到 [`pthread_join()`](https://man7.org/linux/man-pages/man3/pthread_join.3.html) 成功返回，再读取 `x` 就能得到 3。若两个线程要并发访问同一变量且至少一方写入，应使用互斥锁或合适的原子操作，避免数据竞争。

每个线程通常在自己的用户栈上创建局部变量，但两段栈都位于同一地址空间。若 A 把局部变量的地址传给 B，只要对象还存活且访问已同步，B 也能修改它。

### 3. 多线程进程 fork() 后，某个线程写入会怎样？

回到开头的 A、B、C。A、B 共用 M1，C 使用 M2。假设 `fork()` 后三者仍映射到 P，此时 **B 先写**，同样会触发 COW。内核更新的是 M1 的页表，因此 A 和 B 都使用新页 Q，C 继续读旧页 P。判断谁看到新值，关键是看**哪份映射发生了变化**。

**共享映射是另一种情况。** 前面的 COW 分析针对私有映射（`MAP_PRIVATE`）。如果子进程继承的是父进程通过 [`mmap()`](https://man7.org/linux/man-pages/man2/mmap.2.html) 建立的 `MAP_SHARED` 映射，即使各有自己的 `mm_struct`，对这段共享内存的修改也能被对方看到，仍需做好进程间同步。

### 4. 如果“写入”指 write(fd, ...) 呢？

文件描述符走的是另一条路径。以普通文件为例，内核按下面的关系找到对应的文件对象和操作方法。

```text
current → files_struct → fdtable → fd[fd] → struct file → f_op → write / write_iter
```

- **`fork()` 后**，父子各有一张描述符表，父子表中对应的描述符仍引用同一个打开的文件对象（`struct file`）。子进程通过 `write()` 成功写入数据，父进程看到的文件偏移量也会前移。子进程随后 `close(fd)`，只会删除自己表中的这一项。
- **`pthread_create()` 后**，线程共用同一张表。B 执行 `close(fd)` 后，A 再用这个编号可能得到 `EBADF`，也可能因编号已被复用而操作另一个文件。

## 四、任务切换时，哪些状态会改变？

假设同一颗 CPU 先运行 A，后来选中 B。要弄清 A 如何恢复，先看它为什么让出 CPU，再看它把现场留在了哪里。

### 1. 被抢占、阻塞和唤醒

下表以启用对称多处理（SMP）的 Linux 内核为例，列出普通任务 A 的几种典型状态。假设任务没有迁移，各行记录的是相应操作完成后的状态。

| 场景 | A 的 `__state` | `on_rq` | `on_cpu` | 这颗 CPU 的当前任务 |
| --- | --- | --- | --- | --- |
| A 正在执行 | `TASK_RUNNING` | 1 | 1 | A |
| A 被抢占，等待再次运行 | `TASK_RUNNING` | 1 | 0 | B |
| A 等待设备数据，进入可中断睡眠 | `TASK_INTERRUPTIBLE` | 0 | 0 | B |
| A 被唤醒，已入队但尚未执行 | `TASK_RUNNING` | 1 | 0 | B |
| A 再次被选中 | `TASK_RUNNING` | 1 | 1 | A |

- **被抢占和阻塞有什么区别？** 被抢占的 A 仍可运行。阻塞的 A 会离开运行队列，等条件满足或收到能打断等待的信号后才有机会继续。
- **唤醒就等于运行吗？** `TASK_RUNNING`（值为 0）同时覆盖正在运行和就绪等待。唤醒只让 A 重新具备运行资格，调度器选中它以后它才能继续执行。
- **不可中断睡眠会关闭中断吗？** `TASK_UNINTERRUPTIBLE` 描述的是等待方式，普通信号通常不能唤醒这种等待。CPU 仍能响应硬件中断。

切换过程中还有短暂的过渡状态。例如，内核[先置位 B 的 `on_cpu`，稍后清除 A 的 `on_cpu`](https://github.com/torvalds/linux/blob/v6.6/kernel/sched/core.c#L4976-L5006)。两者可以短暂地同时为 1。分析正在切换的 CPU 时，还要结合运行队列的 `rq->curr` 和所处的切换阶段。

### 2. 寄存器保存在哪里？

任务运行时，正在使用的寄存器值在 CPU 上。`thread.cpu_context` 记录切换时保存的值，不会随每条指令更新。

假设 A 在用户态运行，收到一次定时器中断，随后被调度出去。要恢复 A，需要记住两个位置。先回到内核中暂停的地方，等内核处理完毕，再回到用户程序。

| 现场 | 什么时候保存 | ARM64 上的主要内容 | 恢复后继续做什么 |
| --- | --- | --- | --- |
| `pt_regs`，在 A 的内核栈上 | 从用户态进入异常入口时 | `x0–x30`、用户 `sp`、返回 `pc`、`pstate` | 从异常返回，继续用户程序 |
| `A->thread.cpu_context`，嵌在 `task_struct` 内 | A 真正被切换出去时 | `x19–x28`、`x29`（FP）、内核 `sp`、内核返回地址 `pc` | 接着走 A 上次暂停的内核调用链 |
| 浮点、SIMD、TLS 等架构状态 | 按架构和配置分别处理 | 浮点和向量寄存器状态、线程指针等 | 让新任务使用自己的扩展状态 |

```text
A 的 task_struct
├── stack ─────────────→ A 的内核栈
│                        ├── pt_regs       保存被打断的用户现场
│                        └── 内核函数栈帧   保留尚未返回的调用链
└── thread.cpu_context
    ├── sp ────────────→ A 暂停时的内核栈位置
    └── pc ────────────→ 恢复 A 时在内核中继续执行的位置
```

**为什么切换时只保存了部分通用寄存器？** 中断可能发生在任意指令之间，异常入口必须保护被打断的寄存器现场。`cpu_switch_to()` 则位于一次内核函数调用的边界，编译器会按调用约定保护调用后还要用的值。汇编只需额外保存被调用者负责保留的寄存器、栈指针和返回地址等。

具体来说，`cpu_switch_to()` 把内核的 `x30`（LR，链接寄存器）存入 `cpu_context.pc`。恢复时再把它装回 LR，用 `ret` 接着执行内核代码。用户态的 `x30` 和用户返回地址 `pt_regs.pc` 都另存于异常现场。**内核的 `ret` 和最终返回用户态的 `eret` 是两个不同的返回动作。**

### 3. 从 A 切到 B 的过程

```text
__schedule()
    选择 next，若 next == prev，继续运行原任务
    若 next != prev
        context_switch(prev, next)
            处理地址空间
            switch_to() → __switch_to() → cpu_switch_to()
            在恢复后的任务栈上完成切换收尾
```

1. **选任务。** `__schedule()` 在关闭本地硬件中断（IRQ）并持有运行队列锁的关键区内检查 A 的状态，选出 B，并更新 `rq->curr`。只有选中的任务改变，才发生任务切换。
2. **处理地址空间。** 如果 A、B 是同一进程的线程，它们继续用 M1。若改为切到子进程 C，就要切到 M2 对应的地址空间上下文。普通内核线程的 `mm` 通常为 `NULL`，可通过 `active_mm` 借用地址空间上下文。
3. **切栈和寄存器。** `__switch_to()` 处理浮点、TLS 等状态。`cpu_switch_to()` 保存 A 的内核寄存器，装入 B 的寄存器和内核栈指针，并更新内核用来定位 `current` 的 `SP_EL0`。A 的内核栈留在原处，无须整栈复制。
4. **继续 B 的执行。** 如果 B 以前运行过，它沿自己的内核栈从上次暂停处继续。`finish_task_switch()` 等收尾代码释放运行队列锁并重新开启本地 IRQ。A 要等到自己再次被选中，才会从自己的切换点继续。

### 4. 新任务还没运行过，从哪里恢复？

ARM64 的 [`copy_thread()`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/kernel/process.c#L345-L417) 预先把新任务的 `cpu_context.pc` 设为 `ret_from_fork`，并准备好内核栈上的 `pt_regs`。对于普通 `fork()`，子进程的用户现场源自调用线程，返回值寄存器 `x0` 被设为 0。创建 POSIX 线程时，还会设置新的用户栈和 TLS，回到用户态后由线程库引导执行工作函数。

## 五、中断到来，一定会切换任务吗？

**中断可以只打断 A，处理完再返回 A。** 只有调度器选中另一个任务，才会用上前面的切换过程。反过来，A 调用阻塞的 `read()` 主动睡眠，也能在没有新硬件中断到来的情况下让出 CPU。

### 1. 定时器中断打断了用户态的 A

```text
A 在用户态执行
    ↓ IRQ 到达，硬件保存异常返回地址和原处理器状态
进入 EL1，内核把 A 的寄存器现场保存到 pt_regs
    ↓ 执行硬中断处理程序，可能请求重新调度
退出硬中断上下文，检查返回用户态前的待办工作
    ├── 无需切换 → 恢复 A 的 pt_regs → eret → A 继续运行
    └── 选中了 B → 保存 A 的内核上下文 → 恢复 B 的内核上下文
                    等 A 再次被选中，先恢复 A 的内核上下文
                    再恢复 A 的 pt_regs → eret → A 继续运行
```

- **硬件做什么？** [进入 EL1 时](https://documentation-service.arm.com/static/63a065c41d698c4dc521cb1c#page=27)，CPU 将异常返回地址写入 `ELR_EL1`，将原 `PSTATE` 写入 `SPSR_EL1`，其中包含原来的中断屏蔽状态。通用寄存器由入口汇编保存。
- **内核做什么？** `kernel_entry` 先读出用户栈指针，再用 `SP_EL0` 存放 `current`。入口汇编把用户栈指针、通用寄存器和返回信息保存到 A 内核栈上的 `pt_regs` 中。即使处理程序切到这颗 CPU 专用的 IRQ 栈，`current` 仍指向 A。
- **何时可以调度？** 普通硬中断处理程序不能睡眠或直接调用 `schedule()`。时钟中断处理程序可以置位 `TIF_NEED_RESCHED`，请求重新调度，此时 A 的 `__state` 仍可保持 `TASK_RUNNING`。退出硬中断上下文后，返回用户态的路径会检查该标志，必要时调用调度器。即使调用了调度器，也可能再次选中 A。
- **怎样回到用户态？** 返回路径把返回地址和状态写回 `ELR_EL1`、`SPSR_EL1`，恢复通用寄存器，最后执行 `eret`。若 IRQ 打断的是内核代码，异常现场记录的就是被打断的内核状态，能否在返回时抢占还要看内核配置和当时的抢占条件。

### 2. A 等设备，为什么中断里看到的 current 却是 B？

线程 A 调用 `read()` 等待设备数据，驱动在同步的读取路径中执行 `wait_event_interruptible(wq, data_ready)`。假设等待期间没有信号打断，整个过程都发生在同一颗 CPU 上。

| 时刻 | CPU 在做什么 | `current` | A 的状态 |
| --- | --- | --- | --- |
| ① | A 执行系统调用，进入驱动 | A | 正在运行 |
| ② | 数据未到，A 睡眠，调度器切到 B | B | `TASK_INTERRUPTIBLE` |
| ③ | 设备 IRQ 打断 B，驱动确认数据到达 | B | 仍在等待 |
| ④ | 驱动更新条件并调用 `wake_up_interruptible(&wq)` | B | 被唤醒，变为 `TASK_RUNNING` |
| ⑤ | 稍后调度器选中 A，A 重新检查等待条件 | A | 继续执行 `read()`，最终返回用户态 |

这解释了为什么在中断处理程序里打印 `current->pid`，可能看见 B 的 TID。**B 是当时被打断的线程，A 才是等待设备数据的线程。** 如果驱动把工作交给普通 workqueue，回调中的 `current` 通常又会变成执行回调的内核工作线程。

**回到写时复制的例子。** 写保护异常由当前写指令同步触发，修复映射后需要重试这条指令。设备 IRQ 是异步到达的，可能打断任何当时正在该 CPU 上执行的任务。两种情况都需要保存现场，都不必然发生任务切换。

## 六、动手验证父子进程和线程的写入结果

下面的程序先在单线程状态下 `fork()`，等子进程退出，再创建工作线程。输出中的 `parent` 和 `main` 是同一个主线程。两次都让写入者先完成，避免把输出顺序和内存共享混在一起。将代码保存为 `task_demo.c`。

```c
#include <pthread.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

static int x = 1;

static void show(const char *who)
{
    printf("%-7s pid=%ld  &x=%p  x=%d\n",
           who, (long)getpid(), (void *)&x, x);
}

static void *worker(void *arg)
{
    int *p = arg;
    *p = 3;
    show("worker");
    return NULL;
}

int main(void)
{
    pid_t pid = fork();
    if (pid < 0) {
        perror("fork");
        return 1;
    }
    if (pid == 0) {
        x = 2;
        show("child");
        return 0;
    }

    int status;
    if (waitpid(pid, &status, 0) != pid ||
        !WIFEXITED(status) || WEXITSTATUS(status) != 0)
        return 1;
    show("parent");

    pthread_t thread;
    if (pthread_create(&thread, NULL, worker, &x) != 0)
        return 1;
    if (pthread_join(thread, NULL) != 0)
        return 1;
    show("main");
    return 0;
}
```

```bash
cc -std=c11 -Wall -Wextra -O2 -pthread task_demo.c -o task_demo
./task_demo
```

一次可能的输出如下，PID 和地址每次运行都可能变化。

```text
child   pid=2000  &x=0x404040  x=2
parent  pid=1000  &x=0x404040  x=1
worker  pid=1000  &x=0x404040  x=3
main    pid=1000  &x=0x404040  x=3
```

- 对比前两行，`waitpid()` 等到了子进程退出，父进程的 `x` 仍是 1。相同的 `&x` 只说明虚拟地址相同，不能据此判断物理页是否相同。
- 对比后两行，工作线程写入 3，主线程在 `pthread_join()` 成功返回后读到 3。两者的 `getpid()` 相同，在 Linux 中调用 `gettid()` 则能区分它们。

要在 Linux 上观察线程状态，可以选择一个持续运行的多线程进程，把下面的 `1000` 换成实际 PID。示例程序结束很快，通常来不及手动观察。

```bash
pid=1000
ps -L -p "$pid" -o pid,tid,stat,comm
ls "/proc/$pid/task/"
grep -E '^(Name|State|Tgid|Pid|voluntary_ctxt_switches|nonvoluntary_ctxt_switches):' \
    "/proc/$pid/task/$pid/status"
```

最后一条命令从 [`status`](https://man7.org/linux/man-pages/man5/proc_pid_status.5.html) 读取线程组组长的状态和自愿、非自愿上下文切换计数。将路径中的第二个 `$pid` 换成工作线程的 TID，就能查看该线程的计数。一次中断可能原样返回，因此不能用这些计数推算中断次数。

## 七、退出与源码索引

单个线程退出时，内核通过 `do_exit()` 等路径释放该任务持有的资源引用。只要其他线程仍在使用同一个 `mm` 或 `files`，这些共享对象就能继续存在。退出状态的收集和任务结构的最终回收还涉及等待机制、`release_task()` 和引用计数。

| 操作 | 作用范围 |
| --- | --- |
| 原始系统调用 `SYS_exit` | 调用线程 |
| `exit_group()` | 同一 TGID 的整个线程组 |
| `tgkill(tgid, tid, sig)` | 指定线程组中的指定线程 |
| `kill(pid, sig)`，`pid > 0` | 指定进程 |
| `kill(-pgid, sig)`，`pgid > 1` | 指定进程组 |

回看 Linux 6.6 源码时，可以沿着下面几条路径阅读。

| 想查的问题 | 源码入口 |
| --- | --- |
| 每个任务保存哪些字段？ | [`task_struct`](https://github.com/torvalds/linux/blob/v6.6/include/linux/sched.h)、[`mm_struct`](https://github.com/torvalds/linux/blob/v6.6/include/linux/mm_types.h)、[`files_struct`](https://github.com/torvalds/linux/blob/v6.6/include/linux/fdtable.h)、[`struct file`](https://github.com/torvalds/linux/blob/v6.6/include/linux/fs.h) |
| 什么时候写保护，什么时候复制？ | [`copy_present_pte()`](https://github.com/torvalds/linux/blob/v6.6/mm/memory.c#L923-L980) → [`do_wp_page()`](https://github.com/torvalds/linux/blob/v6.6/mm/memory.c#L3338-L3453)，关注 `wp_page_reuse()` 和 `wp_page_copy()` |
| 谁选下一个任务？ | [`__schedule()`](https://github.com/torvalds/linux/blob/v6.6/kernel/sched/core.c#L6576-L6703) → [`context_switch()`](https://github.com/torvalds/linux/blob/v6.6/kernel/sched/core.c#L5324-L5386) |
| ARM64 在哪里换栈？ | [`__switch_to()`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/kernel/process.c#L523-L559) → [`cpu_switch_to()` 和 `ret_from_fork`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/kernel/entry.S#L822-L862) |
| 两份寄存器现场如何对应？ | [`pt_regs`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/include/asm/ptrace.h#L178-L204)、[`cpu_context`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/include/asm/processor.h#L131-L145)、[`kernel_entry` 和 `kernel_exit`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/kernel/entry.S#L198-L460) |
| 中断退出时何时调度？ | [`el0_interrupt()`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/kernel/entry-common.c#L749-L764) → [`do_notify_resume()`](https://github.com/torvalds/linux/blob/v6.6/arch/arm64/kernel/signal.c#L1281-L1314)，参见[内核入口与退出文档](https://docs.kernel.org/6.6/core-api/entry.html) |
| 任务退出时怎样释放资源？ | [`do_exit()` 和 `release_task()`](https://github.com/torvalds/linux/blob/v6.6/kernel/exit.c) |
