---
title: "一次 `new` 到底做了什么？从对象构造追到第一次写入内存页"
date: 2026-12-30 08:07:27
updated: 2026-12-30 08:07:27
categories:
  - "学习"
  - "现代 C++ 实践"
permalink: /notes/现代c-实践/04-从new到内存页的分配与释放/
series: "现代 C++ 实践"
series_order: 4
---

一帧图像处理完，日志里能看到析构函数执行，进程的常驻内存却没降。另一次，构造函数抛出异常，日志里连析构函数都没有。这两种现象单独看都不足以判断泄漏。

先分清三个问题。**谁拥有对象？谁管理它用的那块存储？操作系统此时为这段地址保留了多少物理页？** 先用 C++ 日志观察前两件事，再用独立的匿名映射实验观察第三件事。

## 1. 从一行代码画出两块存储

```cpp
auto packet = std::make_unique<Packet>(false);
```

假设 `Packet` 包含一个 `Buffer` 成员，`Buffer` 里有一个非空的 `std::vector<int>`。下面是对象关系图，省略了对齐和实现细节。

```text
局部变量 packet（unique_ptr）
    │ 独占
    ▼
Packet 的存储
└── Buffer payload
    └── vector<int> values ──管理──► 连续的元素存储 [10, 20, 12]
```

- `sizeof(Packet)` 包含成员对象自身占的空间。想估计元素缓冲区的大小，另看 `values.capacity() * sizeof(int)`，分配器元数据和对齐开销还要另计。
- 移动 `packet` 转交的是管理权。这一步没有复制 `Packet`，也没有按元素搬运 `values`。
- 执行 `packet.reset()` 会调用删除器。本例用普通单对象 `delete`，依次执行析构和存储释放。分配器之后可能保留这块存储供下次使用。

## 2. 分配、初始化和清理按什么顺序发生？

以本例普通的单对象 `new Packet(false)` 为准，类型没有超常对齐，也没有采用特殊的销毁式删除。

| 阶段 | 发生了什么 | 此时能否使用完整的 Packet |
| --- | --- | --- |
| 请求存储 | 查找分配函数，本例先进入 `Packet::operator new`，再委托给全局分配函数 | 还没有构造完成 |
| 初始化成员 | 按声明顺序初始化成员，`payload.values` 为自己的元素准备存储 | 构造仍在进行 |
| 运行构造函数体 | 完成校验，成功退出后 `new` 表达式交付指针，`make_unique` 用它建立所有权 | 可以 |
| 正常销毁 | 执行 `~Packet()` 函数体，再逆序销毁成员。`~Buffer()` 函数体完成后，`vector` 才释放自己的元素存储 | 只能遵循析构期间的访问规则 |
| 归还外层存储 | 调用 `Packet::operator delete`，本例再委托给全局释放函数 | 旧指针不能再解引用 |

这里需要区分两类失败。普通抛出式分配函数若抛出 `std::bad_alloc`，构造尚未开始。若存储已经分到，成员或构造函数体抛出异常，则要回退已经完成的初始化。具体规则见 C++ 工作草案的 [new 表达式](https://eel.is/c++draft/expr.new)、[构造失败时的清理](https://eel.is/c++draft/except.ctor)和 [delete 表达式](https://eel.is/c++draft/expr.delete)。

## 3. 实验一　构造失败，谁释放已经拿到的内存？

只跟踪 `Packet` 这一层，避免把日志库和容器的其他分配混在一起。类内这对分配函数专用于演示，正常业务里优先使用标准容器和智能指针。

保存为 `lifetime.cpp`。

```cpp
#include <cstddef>
#include <cstdio>
#include <memory>
#include <new>
#include <vector>

struct Buffer {
    std::vector<int> values{10, 20, 12};
    Buffer()  { std::puts("  Buffer+"); }
    ~Buffer() { std::puts("  Buffer-"); }
};

struct Invalid {};

struct Packet final {
    static void* operator new(std::size_t n) {
        void* p = ::operator new(n);
        std::puts("allocate Packet");
        return p;
    }
    static void operator delete(void* p) noexcept {
        std::puts("free Packet storage");
        ::operator delete(p);
    }

    Buffer payload;
    explicit Packet(bool fail) {
        std::puts("  enter Packet()");
        if (fail) throw Invalid{};
        std::puts("  Packet ready");
    }
    ~Packet() { std::puts("  ~Packet()"); }
};

int main() {
    std::puts("success");
    { auto p = std::make_unique<Packet>(false); }
    std::puts("failure");
    try {
        auto p = std::make_unique<Packet>(true);
    } catch (const Invalid&) {
        std::puts("caught Invalid");
    }
}
```

```bash
c++ -std=c++20 -O0 -g -Wall -Wextra -Wpedantic -pthread lifetime.cpp -o lifetime
./lifetime
```

运行结果如下。

```text
success
allocate Packet
  Buffer+
  enter Packet()
  Packet ready
  ~Packet()
  Buffer-
free Packet storage
failure
allocate Packet
  Buffer+
  enter Packet()
  Buffer-
free Packet storage
caught Invalid
```

**对照两条路径的最后几行。** 正常路径在 `unique_ptr` 离开作用域时先进入 `~Packet()`。失败路径中，`payload` 已构造完成，所以有 `Buffer-`。这里使用的非委托构造函数没有完成，因此不会执行 `~Packet()`。`new` 表达式找到了匹配的释放函数，归还外层存储后异常才到达调用方。此时局部变量 `p` 还没有成功初始化。

再做一个小改动。把抛出点移到 `Buffer` 的构造函数体内，并用参数控制它只在第二轮抛出。此时 `values` 已构造完成，会被自动清理，`~Buffer()` 和 `~Packet()` 的函数体都不会运行。若只用一个裸指针保存刚申请的资源，打算在 `~Packet()` 里手工释放，这条异常路径就可能漏掉它。

### 怎样追到容器内部？

把 `values` 看作另一个管理者。`reserve(n)` 在现有容量不足时取得更大的存储，把已有元素迁移过去。它自身不增加元素个数。`resize(n)` 增大长度时需要构造新增元素。`clear()` 销毁现有元素，容量仍然保留。发生重分配后，指向旧元素的引用、指针和迭代器失效，即使外层 `packet.get()` 一直没变。

想观察这些差异，记录 `size()`、`capacity()`，在扩容前后分别观察当前的 `data()`。不要解引用扩容前保存的指针。参见 [vector 的容量规则](https://eel.is/c++draft/vector.capacity)和[容器扩容实验](/notes/高性能c-并行编程/05-vector容器优化编程/)。

## 4. 从分配器到 Linux 的内存页

C++ 允许实现选择全局分配函数的底层机制，标准没有要求每次都调用 `malloc`。下面只讨论使用 glibc 分配器的一种常见 Linux 配置。替换分配器、启用 Sanitizer 或使用其他操作系统，都可能改变观察结果。

```text
一次动态存储请求
    ├─ 分配器已有可用块 → 直接复用，可能没有系统调用
    └─ 需要更多地址空间 → 扩展堆，或建立新的映射
                                  ↓
                 访问尚未建立相应页映射的地址
                                  ↓
                  内核处理缺页，建立或更新映射
```

1. **先找可复用的块。** 对合适大小的请求，启用线程缓存的 glibc 可以从当前线程的 tcache 取块。没有命中还可能从 arena 管理的空闲块获得。线程数增加后，每线程缓存和多个 arena 可能增加保留的内存。
2. **必要时再向内核申请。** 分配器可能扩展堆或使用 `mmap`。阈值、已有空闲块和运行时配置都会影响选择。不能只看请求大小就断言本次一定走哪个系统调用。
3. **真正访问时再观察页。** 对普通私有匿名映射，首次读取可能使用共享零页，首次写入通常需要可写的物理页。分配器写元数据、构造函数初始化数组时也可能早已触发访问。看到 `new` 返回后再测，容易漏掉这部分工作。
4. **释放后再看归属。** 小块可能进入缓存或空闲链表。一页里若还有存活的对象，分配器通常不能整页归还。单独映射的大块则可能被解除映射。因此要分别记录活对象数、容器容量、分配器保留量和进程常驻集（RSS）。

可对照 [C++ 全局分配函数](https://eel.is/c++draft/new.delete.single)、[glibc 的内存分配参数](https://sourceware.org/glibc/manual/latest/html_node/Memory-Allocation-Tunables.html)、[Linux malloc 实现说明](https://man7.org/linux/man-pages/man3/malloc.3.html)和[内核匿名内存说明](https://docs.kernel.org/admin-guide/mm/concepts.html)。

## 5. 实验二　映射 16 MiB 和逐页写入的成本一样吗？

这个独立程序直接建立匿名映射，绕开 C++ 对象构造和通用堆分配器，适用于支持 `MAP_ANONYMOUS` 的 Linux 和 macOS。它统计映射、第一遍写入、第二遍写入三个阶段的次缺页增量。`volatile` 用于让两轮写入都被执行，不提供线程同步。

保存为 `pages.cpp`。

```cpp
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <sys/mman.h>
#include <sys/resource.h>
#include <unistd.h>

long faults() {
    rusage u{};
    if (getrusage(RUSAGE_SELF, &u) != 0) {
        std::perror("getrusage");
        std::exit(1);
    }
    return u.ru_minflt;
}

int main() {
    const long page = sysconf(_SC_PAGESIZE);
    if (page <= 0) return 1;
    constexpr std::size_t n = 16 * 1024 * 1024;
    const auto step = static_cast<std::size_t>(page);
    const long a = faults();
    void* raw = mmap(nullptr, n, PROT_READ | PROT_WRITE,
                     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (raw == MAP_FAILED) { std::perror("mmap"); return 1; }
    const long b = faults();
    auto* bytes = static_cast<volatile unsigned char*>(raw);
    for (std::size_t i = 0; i < n; i += step) bytes[i] = 1;
    const long c = faults();
    for (std::size_t i = 0; i < n; i += step) bytes[i] = 2;
    const long d = faults();
    if (munmap(raw, n) != 0) { std::perror("munmap"); return 1; }
    std::printf("page=%ld steps=%zu map=%ld first=%ld second=%ld\n",
                page, (n + step - 1) / step, b-a, c-b, d-c);
}
```

```bash
c++ -std=c++20 -O0 -g -Wall -Wextra -Wpedantic -pthread pages.cpp -o pages
./pages
```

一次 macOS arm64 运行记录如下，数值仅用于读懂各列。

```text
page=16384 steps=1024 map=0 first=1024 second=0
```

本次基础页大小为 16 KiB，因此循环写了 1024 个位置。若基础页为 4 KiB，同一段映射会写 4096 个位置。`ru_minflt` 统计进程无需磁盘 I/O 即可处理的缺页，不能直接当成物理页数或 RSS。大页、预取、写时复制、其他线程活动与平台记账方式都可能改变结果。看三列的差异，不要把某个缺页数写成跨平台断言。

在 Linux 上还可以执行 `strace -e trace=brk,mmap,munmap ./pages`，按长度找 16777216 字节的映射。动态库加载也会产生映射。逐页写时发生的缺页不会逐条显示成程序主动调用的 `mmap`。参见 [mmap](https://man7.org/linux/man-pages/man2/mmap.2.html) 和 [getrusage](https://man7.org/linux/man-pages/man2/getrusage.2.html)。

## 6. 请求结束了，RSS 还高，下一步查哪里？

| 观察 | 下一步验证 |
| --- | --- |
| 已经停止接收请求，活对象数还在增长 | 排空队列，检查长寿命回调、缓存和循环引用。用[所有权实验](/notes/现代c-实践/02-智能指针与所有权/)追踪最后一个强引用 |
| 活对象数回落，工作线程保留的容器容量很大 | 比较一轮大请求前后的 `capacity()`。区分逻辑清空、销毁容器和归还内存资源 |
| 请求级对象都销毁了，arena 仍占空间 | 先让所有依赖该资源的容器结束生命周期，再观察资源 `release()` 前后的上游分配，见[PMR 与内存池](/notes/高性能c-并行编程/13-std-pmr与内存池/) |
| 固定并发、相同输入下，第二轮稳定在第一轮峰值附近 | 检查缓存和碎片。稳定的平台值只能作为线索，还要结合[泄漏检测](/notes/现代c-实践/14-内存泄漏检测与管理/)及[系统性能数据](/notes/liunx-c-工程化/3-liunx性能优化笔记/) |

最后把 `Packet` 换成[队列里的多态任务](/notes/现代c-实践/20-多线程任务交接与多态对象的生命周期/)。分配可能在提交线程发生，最后一次释放却在工作线程发生。对象随所有权移动，线程局部的内存资源不会自动跟着移动。若任务借用了提交线程的短期 arena，必须确保资源覆盖排队、执行和析构的全过程。
