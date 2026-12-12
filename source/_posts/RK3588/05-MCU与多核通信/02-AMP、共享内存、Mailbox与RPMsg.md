---
title: "AMP、共享内存、Mailbox 与 RPMsg"
date: 2026-10-23 15:55:10
updated: 2026-10-23 15:55:10
categories:
  - "学习"
  - "RK3588"
  - "05-MCU与多核通信"
permalink: /notes/rk3588/05-mcu与多核通信/02-amp-共享内存-mailbox与rpmsg/
series: "RK3588"
series_order: 21
mermaid: true
---

## 解决的问题

在独立运行 Linux、RTOS 或裸机的处理器间安全传递消息与数据，并在队列满、缓存不一致、单侧重启时恢复通信。本文面向通用 AMP 设计，不表示当前 RK3588 BSP 已支持对应 remoteproc 驱动，也不用于解释独立板载 STM8 的 I²C 链路。

## 原理

### 核间通信的主线：数据、队列、通知

在双方能够访问同一片内存的 AMP 系统中，一种常见方案是：

**共享内存存数据 → 队列管理数据与所有权 → Mailbox / IPI 通知对方 → 应用协议说明数据含义。**

```mermaid
flowchart LR
    subgraph Linux侧
        A[业务程序] <--> B[通信驱动]
    end
    subgraph 共享内存
        Q1[Linux → 实时侧队列]
        Q2[实时侧 → Linux 队列]
    end
    subgraph 实时侧
        C[通信任务] <--> D[控制任务]
    end
    B --> Q1 --> C
    C --> Q2 --> B
    B -. Mailbox / IPI 通知 .-> C
    C -. Mailbox / IPI 通知 .-> B
```

| 部分 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| 共享内存 | 存放消息、描述符或大块数据 | 不自动解决并发与一致性 |
| Ring Buffer / Virtqueue | 组织待处理数据、管理缓冲区流转 | 不保证业务命令执行成功 |
| Mailbox / IPI | 通知对端检查队列，唤醒处理流程 | 不等同于数据已经被消费 |
| 应用协议 | 定义命令、响应、状态、超时与版本 | 不代替底层内存同步 |

Mailbox 常由硬件寄存器或 FIFO 实现，有些能够直接携带少量数据。IPI 是核间中断机制；具体平台可能通过 Mailbox 或其他中断硬件完成通知，二者不是所有平台上都能互换的名称。[Linux Mailbox 框架](https://www.kernel.org/doc/html/v6.6/driver-api/mailbox.html)

#### 一次 Linux → 实时侧通信

```mermaid
sequenceDiagram
    participant L as Linux 发送端
    participant S as 共享内存
    participant M as Mailbox / IPI
    participant R as 实时侧
    L->>S: 检查可用槽位，写入命令
    L->>S: 同步数据，发布队列索引
    L->>M: 按平台要求完成排序后通知对端
    M-->>R: 触发中断 / 唤醒通信任务
    R->>S: 同步索引与数据，检查待处理消息
    S-->>R: 读取并复制命令
    R->>S: 发布消费进度，释放槽位
    R->>R: 校验并执行命令
    R->>S: 向反向队列写入结果并发布
    R->>M: 通知 Linux 读取结果
    M-->>L: 唤醒接收流程
    L->>S: 同步并读取响应，按序号匹配请求
```

这里“同步”包含什么，取决于双方的缓存属性与硬件一致性，详见下文“Cache、内存屏障与地址”。中断处理应尽量短，耗时业务交给任务或线程。

#### 三种完成状态不能混用

1. **提交 / 发送完成**：本端把消息交给通信层，或完成一次硬件发送。
2. **接收 / 入队确认**：对端已收到或接纳命令。
3. **业务执行完成**：电机到位、采样结束等实际任务已经完成。

例如 `SET_TARGET(seq=42)` 可以先返回 `ACCEPTED(seq=42)`，执行结束后再返回 `DONE(seq=42, status=0)`。ACK 的具体含义必须写入协议，不能把一次中断、一次发送返回成功或队列槽位释放当成动作完成。

### Ring Buffer：怎样组织双向消息

#### 先用两个 SPSC 队列理解

SPSC（Single Producer Single Consumer）表示单生产者、单消费者。为避免多个写入者竞争，最简单的双向设计是：

| 队列 | 生产者 | 消费者 |
| --- | --- | --- |
| Linux → 实时侧 | Linux 通信发送流程 | 实时侧通信接收流程 |
| 实时侧 → Linux | 实时侧通信发送流程 | Linux 通信接收流程 |

同一侧若有多个线程或中断都要发送，应先串行化为一个逻辑生产者，或使用专门支持多生产者的设计。**Linux 内部的锁只能协调参与这把锁的执行者，不能直接约束另一套 RTOS。**

#### head、tail 与满空判断

本文约定 `head` 是下一次写入位置，`tail` 是下一次读取位置。不同项目命名可能相反，要先看实现。

```text
槽位：  0    1    2    3    4    5    6    7
数据： [ ]  [ ]  [A]  [B]  [C]  [ ]  [ ]  [ ]
                 ↑              ↑
               tail=2         head=5
```

对容量为 `N`、预留一个空槽的固定槽位队列：

```text
next(i) = (i + 1) % N
空：head == tail
满：next(head) == tail
有效容量：N - 1
```

预留空槽是为了区分“空”和“满”，不是所有环形队列都必须这样设计。使用单调计数器等方案时，判断规则会不同。

#### 先写内容，再发布；读完内容，再释放

下面是**具有一致内存视图时的概念伪代码**，只说明顺序，不是可直接移植的跨系统代码。`load_acquire` / `store_release` 表示获取 / 发布语义；实际访问原子性、共享内存属性和同步原语必须按平台实现。

```text
生产者（只有它修改 head）：
    h = 本端 head
    t = load_acquire(共享 tail)
    if next(h) == t:
        return 队列满
    slots[h] = message
    store_release(共享 head, next(h))   // 内容先可见，再宣布可读
    notify_remote()                    // 还需满足平台的通知排序要求

消费者（只有它修改 tail）：
    t = 本端 tail
    h = load_acquire(共享 head)
    if h == t:
        return 队列空
    local_message = copy(slots[t])
    store_release(共享 tail, next(t))   // 读完再归还，允许生产者复用
    process(local_message)
```

这包含两组配对：生产者发布 `head`，消费者获取后读取；消费者发布 `tail`，生产者获取后复用槽位。只有前一组同步是不完整的。

消费者必须先复制消息，再释放槽位；如果直接持有共享内存中的指针处理，就要延迟释放，否则生产者可能覆盖正在使用的数据。[Linux 环形缓冲区与内存顺序](https://www.kernel.org/doc/html/v6.6/core-api/circular-buffers.html)

#### 队列满时怎么办

| 数据类型 | 可采用的策略 |
| --- | --- |
| 必须执行的控制命令 | 返回忙、有限等待、上层流控，保留超时反馈 |
| 允许丢样的遥测数据 | 丢弃本次新样本，记录丢弃计数 |
| 只关心最新值的状态 | 单独设计带版本号的最新状态区或覆盖协议 |

不能在上述 SPSC 实现中让生产者随意移动 `tail` 来“丢最旧数据”：这破坏了单写者约定，还可能覆盖消费者正在读取的槽位。

队列只能吸收短时突发。如果长期生产速度超过消费速度，增加容量只能推迟队列满，最终仍需限速、减负或调整业务。

### Cache、内存屏障与地址：正确性的关键

#### 共享物理内存，不代表共享同一份缓存视图

在**非硬件一致性**的系统中，可能发生：

```text
Linux 写消息 → 数据仍在 Linux Cache 中
Linux 发通知 → 实时侧收到中断
实时侧读共享 DDR → 读到旧消息
```

反过来，实时侧已经更新内存，Linux 仍可能读到本地缓存中的旧副本。是否存在这个问题，取决于实际互连、内存映射和缓存属性，不能只按 CPU 型号判断。

| 机制 | 解决的问题 | 不能替代什么 |
| --- | --- | --- |
| Cache Clean / 写回 | 将本端脏缓存写回到要求的可见点 | 不代替发布顺序与所有权管理 |
| Cache Invalidate / 失效 | 避免继续使用本端旧缓存副本 | 不代替发送端写回 |
| 内存屏障、release / acquire | 约束相关访问的顺序 | 不自动刷新非一致性缓存 |
| 原子访问 | 防止共享字段出现撕裂等并发问题 | 不自动保证所有数据可见 |
| `volatile` | 对相关访问施加编译器层面的要求 | 不提供完整的原子、排序与缓存同步 |

即使内存具有硬件一致性，也仍需满足并发访问与发布顺序；非缓存映射也不意味着可以忽略内存顺序。[Linux 内存屏障说明](https://www.kernel.org/doc/html/v6.6/core-api/wrappers/memory-barriers.html)

#### 非一致性区域还要同步索引

前面的 SPSC 伪代码不能原样用于非一致性缓存区。一个概念上的发布与接收过程是：

1. 生产者同步并读取对端的 `tail`，确认槽位已经归还。
2. 写入消息，对消息所在范围执行所需写回，并保证该步骤完成。
3. 更新 `head`，同步 `head` 所在范围，保证对端能观察到发布结果。
4. 按平台要求完成内存与 MMIO 访问排序，再触发通知。
5. 消费者同步并读取 `head`，确认有新消息；同步消息范围后读取数据。
6. 消费者读完后发布并同步 `tail`，让生产者能够安全复用。

这是逻辑要求，具体 Clean、Invalidate、屏障的范围、顺序和完成条件以 BSP / 通信库实现为准。

**队列索引、描述符和数据都属于共享协议，不能只刷新 payload。** 两端各自写入的控制字段应按双方所需的缓存维护粒度隔离；避免双方修改同一 Cache Line，导致整行写回覆盖对方更新。Invalidate 也不能随意作用于仍含本端有效脏数据的区域。

Linux 侧优先使用平台驱动和适用的 DMA / 共享内存 API，实时侧使用匹配的平台适配层。DMA API 的适用性还依赖设备和映射关系，不能把普通指针直接交给同步函数就认为已经完成跨核共享；即使是 coherent DMA 内存，相关访问仍可能需要屏障。[Linux DMA API 指南](https://www.kernel.org/doc/html/v6.6/core-api/dma-api-howto.html)

#### 双方看到的地址未必相同

| 地址 | 含义 |
| --- | --- |
| Linux 虚拟地址 | Linux 内核或进程当前地址空间中的地址 |
| CPU 物理地址 | Linux CPU 访问系统内存时对应的物理地址 |
| DMA / 总线地址 | 设备侧经互连或 IOMMU 使用的地址 |
| 远端地址 | 远端处理器自身地址空间中的地址 |

共享协议通常传**约定内存池内的偏移量、长度、缓冲区编号**，由双方各自转换；不能把 Linux 指针直接交给实时侧解引用。即使传物理地址，也必须确认对端可访问且地址转换一致。

设备树 `reserved-memory` 可以用于保留区域，避免被 Linux 常规内存分配占用，但不会自动建立双方映射、保证 Cache 一致性或完成访问权限配置。具体分配也可能由 remoteproc 等框架管理。[reserved-memory 绑定说明](https://github.com/devicetree-org/dt-schema/blob/main/dtschema/schemas/reserved-memory/reserved-memory.yaml)

### Linux 标准框架：remoteproc、RPMsg、VirtIO、OpenAMP

先把生命周期管理与消息传输分开：

```mermaid
flowchart TB
    A[Linux 业务程序] <--> B[用户态接口 / 业务驱动]
    B <--> C[RPMsg：通道、Endpoint、消息]
    C <--> D[VirtIO / Virtqueue：描述符与缓冲区流转]
    D <--> E[共享内存 + 平台通知机制]
    E <--> F[实时侧 RPMsg 实现，例如 OpenAMP]
    F <--> G[实时业务任务]
    R[remoteproc：固件与生命周期] -. 管理 .-> H[远端处理器]
    H -. 运行 .-> F
```

| 组件 | 职责 | 容易混淆的点 |
| --- | --- | --- |
| `remoteproc` | 在平台支持下管理远端固件、启动 / 停止及资源 | 不是每条消息都经过的传输层 |
| `RPMsg` | 提供消息总线、通道和 Endpoint，按地址分发消息 | 不是业务完成确认，也不自动定义业务协议 |
| `VirtIO / Virtqueue` | 在典型 virtio RPMsg 方案中管理共享缓冲区 | Vring 不是简单的 `head/tail` 数据数组 |
| `Mailbox` 驱动 | 使用平台硬件发送通知或短消息 | 是否用 Mailbox、如何 kick 队列取决于平台 |
| `OpenAMP` | 提供可用于裸机 / RTOS 的 AMP 通信与管理组件 | 仍需要内存、Cache、中断等平台适配 |

RPMsg Endpoint 使用源 / 目的地址分发消息，与内存地址、I²C 设备地址不是同一概念。Linux 用户程序需要通过相应驱动暴露的接口访问；某些 BSP 提供 RPMsg 字符设备，但不能假定所有系统都存在固定名称的设备节点。[Linux RPMsg 文档](https://www.kernel.org/doc/html/v6.6/staging/rpmsg.html)

#### 启动时通常发生什么

在典型的 Linux remoteproc + virtio RPMsg 集成中：

1. 平台驱动准备远端运行环境，加载固件并配置所需资源。
2. 固件的 resource table 描述所需资源及 VirtIO / Vring 等信息。
3. 远端启动，双方建立队列并按约定发现或创建消息通道。
4. RPMsg 业务驱动绑定通道，建立 Endpoint 后进行应用握手。

具体平台也可能由引导程序提前启动远端，再由 Linux 接管或连接。resource table、设备树和驱动如何配合，应按目标 BSP 核对。[Linux remoteproc 文档](https://www.kernel.org/doc/html/v6.6/staging/remoteproc.html)

OpenAMP 提供与 Linux remoteproc / RPMsg 配合的组件；移植时仍需正确实现共享内存映射、Cache 维护、中断和同步等适配。[OpenAMP 官方说明](https://openamp.readthedocs.io/en/latest/open-amp/README.html)

**采用标准框架可以复用传输机制，但启动握手、命令语义、超时恢复和实时保护仍需业务设计。** 前面的 SPSC 队列用于理解原理，不应拿它替换框架已有的 Virtqueue 实现。

#### 小消息与大数据分开考虑

控制命令、状态、故障码适合通过 RPMsg 等消息通道传递。图像、波形等大块数据可以使用共享缓冲池，通过消息传递 `buffer_id / offset / length / generation`，减少重复搬运。

这需要明确缓冲区的申请、写入、交接、读取和归还。**共享内存不等于零拷贝**，发送与接收路径仍可能复制数据；零拷贝也不等于不需要同步。

DMA-BUF 解决 Linux 内部缓冲区共享等问题，不会自动让远端处理器理解某个文件描述符。若远端要访问对应数据，仍需平台映射、地址转换、同步与生命周期协议。[Linux DMA-BUF 文档](https://www.kernel.org/doc/html/v6.6/driver-api/dma-buf.html)

### 消息协议与异常恢复

#### 消息头至少表达什么

可用下面的逻辑格式理解，实际协议按需取舍：

```text
version | type | generation | seq | length | status | payload
```

| 字段 | 用途 |
| --- | --- |
| `version` | 识别协议版本，拒绝不兼容格式 |
| `type` | 区分命令、响应、事件、心跳 |
| `generation` | 区分本次会话与重启前的旧会话 |
| `seq` | 关联请求与响应，辅助检测重复、丢失 |
| `length` | 校验实际数据长度和缓冲区边界 |
| `status` | 返回接收、执行或失败状态，含义由协议明确 |

约定固定字段宽度、字节序、对齐及最大消息长度；不要直接把带指针、编译器填充或不同 ABI 的 C 结构体作为跨核协议。校验和是否需要取决于传输与故障模型，不能代替边界和字段合法性检查。

#### 超时不一定意味着对端没执行

```text
Linux 发送命令 → 实时侧执行成功 → 响应未及时到达 → Linux 超时
```

此时盲目重发“前进一步”“计数加一”等命令，可能产生重复动作。

可以优先使用幂等命令，例如“将目标设为 90°”；对不能重复执行的操作，使用会话号与序号去重、结果查询或明确的状态机。去重记录跨重启能否保留也必须定义，单靠 `seq` 不能保证跨故障的“恰好执行一次”。

#### 启动与重启是一套协议

一种可行的会话流程是：

```text
资源准备 → 单一初始化方建立队列 → READY / 版本协商
        → 确认 generation 与能力 → 进入业务通信
        → 超时或重启 → 停止旧会话 → 重新建链
```

复位某一侧前后，需要确认旧端不再访问共享缓冲区，再重建索引与所有权；不能两端同时清零队列。旧响应、旧 buffer_id 和未完成请求应按新会话规则作废或恢复，避免重放旧命令。

#### 通知、心跳和实时保护

- **通知是提示，队列状态是依据**：一次中断可能对应多条消息；接收任务应持续处理待处理数据，忙时可以分批调度，不能假定一次中断只取一条。
- **防止丢唤醒**：准备休眠或重新使能通知时，需要与队列复查配合；只在“空变非空”时通知会引入竞争，必须按平台 / 框架协议处理。
- **故障检测要有兜底**：按系统需要设置超时、定期复查或心跳，通知丢失后不能无限等待。
- **心跳不等于业务健康**：通信任务还活着，控制任务也可能已经卡住；心跳应结合关键任务进度或独立监控判断。
- **实时侧自主保护**：通信中断、命令过期或 Linux 重启时，按设备要求进入停机、保持或其他明确状态，不能无限维持未受约束的动作。

## 示例：READY、ACCEPTED与DONE的会话状态机

**类型：可独立运行的 Python 3 教学模型。** 使用标准库，不操作共享内存或硬件；用于验证应用消息的会话、序号和超时语义，不能替代 RPMsg/缓存/中断实现。保存为 `session_demo.py` 后运行，预期输出 `session checks passed`。

模型约定：READY 带本次启动后新建的会话标识；Linux 建链使用两端启动标识组合成的 `session`。`ready()` 只在完成本轮 HELLO/挑战值握手、确认回应属于当前建链后调用，不能将任意迟到 READY 直接送入它。一个时刻仅有一个在途命令，序号不回绕；进入新会话后取消旧会话等待。接受超时或执行超时进入 `UNKNOWN`，必须 QUERY/人工收敛后才能继续，不能断言“未执行”。

```python
from dataclasses import dataclass

@dataclass
class Pending:
    seq: int
    state: str
    deadline: float

class Client:
    def __init__(self):
        self.session = None
        self.next_seq = 1
        self.pending = None
        self.last_result = None

    def ready(self, session):
        if not session:
            raise ValueError("empty session")
        if session != self.session:
            self.session = session
            self.next_seq = 1
            self.pending = None   # 旧命令实际结果仍需业务核对
            self.last_result = None

    def submit(self, now):
        if self.session is None or self.pending is not None:
            raise RuntimeError("not ready or unresolved request")
        seq = self.next_seq
        self.next_seq += 1
        self.pending = Pending(seq, "SENT", now + 0.2)
        return (self.session, seq, "SET_TARGET")

    def receive(self, session, seq, kind, status, now):
        p = self.pending
        if session != self.session or p is None or seq != p.seq:
            return "ignored"
        if kind == "ACCEPTED" and p.state == "SENT":
            p.state, p.deadline = "ACCEPTED", now + 2.0
            return "accepted"
        if kind == "DONE":  # ACCEPTED 丢失时，DONE 本身可证明已完成
            self.last_result = (session, seq, status)
            self.pending = None
            return "done"
        return "ignored"

    def tick(self, now):
        p = self.pending
        if p is not None and now >= p.deadline:
            p.state = "UNKNOWN"  # 保留请求，等待查询或新会话收敛
            return "query required"
        return "waiting"

if __name__ == "__main__":
    c = Client()
    c.ready("linux-A:mcu-1")
    session, seq, _ = c.submit(0.0)
    assert c.receive(session, seq + 1, "DONE", 0, 0.01) == "ignored"
    assert c.receive(session, seq, "ACCEPTED", 0, 0.1) == "accepted"
    assert c.tick(2.2) == "query required"
    assert c.receive(session, seq, "DONE", 0, 2.3) == "done"
    assert c.receive(session, seq, "DONE", 0, 2.4) == "ignored"
    c.submit(3.0)
    c.ready("linux-A:mcu-2")   # 实时侧单独重启
    assert c.receive(session, 2, "DONE", 0, 3.1) == "ignored"
    new_session, _, _ = c.submit(3.2)
    assert new_session != session
    print("session checks passed")
```

实时侧必须以 `(session, seq)` 为键去重：第一次接纳时返回 ACCEPTED，同一命令执行中再次收到则返回已有状态，执行后再次收到则重发保存的 DONE；相同键但不同参数应拒绝。缓存有界，过期键不能被误当新命令接受，需限制重试窗口或明确拒绝无法确认的旧序号。结果缓存随 MCU 重启丢失时，不能承诺跨重启恰好执行一次。

```text
READY(session, version, capabilities)
    → Linux确认会话 → SET_TARGET(session, seq, payload)
    → ACCEPTED(session, seq) → DONE(session, seq, status)
                     ↘ 超时 → QUERY(session, seq)
对端重启 → 新READY → 废止旧在途引用 → 重新核对业务状态
```

共享缓冲的 `generation` 与会话一起验证。资源重新初始化必须由唯一负责方执行，并先确认旧处理器已停止访存；仅换一个 session 字符串并不能消除旧 DMA 或旧核心的访问。

## 常见错误与落地排查

### 落地与排查：按哪条路径检查

#### 实现顺序

1. **确认架构**：通信对象是片内处理器还是外接 MCU，双方分别运行什么软件。
2. **确认平台支持**：查目标 BSP 的 remoteproc、RPMsg、Mailbox 驱动、示例固件和内核配置。
3. **确认资源**：共享区域、地址转换、访问权限、缓存属性、中断号及外设归属。
4. **最小闭环**：先完成 READY 与带序号的 echo / ping-pong，再接入业务。
5. **验证边界**：队列满、长度非法、超时、通知合并、单侧重启与旧消息处理。
6. **测量负载**：记录往返时延、抖动、队列深度、丢弃数与 CPU 占用，再决定是否批量通知或共享大缓冲区。

#### 常见现象与排查方向

| 现象 | 优先检查 |
| --- | --- |
| 远端固件启动失败 | 固件格式、加载 / 入口地址、时钟、复位、电源、平台驱动日志 |
| 有 remoteproc，没有 RPMsg 通道 | 是否支持该传输、VirtIO 资源、双方队列配置、服务发现与驱动匹配 |
| 共享内存有数据，但没有通知 | Mailbox 通道、中断路由、使能、通知条件与 MMIO 排序 |
| 有中断，但读不到新消息 | 共享区域是否一致、head 是否同步、Cache 属性、发布顺序 |
| 偶发读到旧数据或消息损坏 | Cache Line 共用、缓冲区提前复用、字段原子性、越界、多生产者竞争 |
| 持续发送后卡住 | 消费端是否释放缓冲区、队列是否满、是否遗漏唤醒或错误处理 |
| 单侧重启后通信异常 | 会话代数、旧索引、旧描述符、通道重建和未完成请求清理 |
| 命令已确认但设备没动作 | ACK 的含义、控制任务状态、参数校验、业务执行结果 |

这些是通用检查路径，不代表当前板卡已出现上述问题。查看目标板的 `/sys/class/remoteproc/`、`/sys/bus/rpmsg/devices/` 和内核日志，可以辅助判断已注册的框架对象；目录为空或不存在时，还需结合内核配置和平台驱动，不能单凭目录推断硬件能力。

- 收到 READY 只表示协商的启动阶段就绪，不能证明旧执行器任务已经安全结束。
- `rpmsg_send()` 的成功仅表示传输提交；Linux 6.6 文档中的发送函数可能等待可用发送缓冲，不能直接放到硬中断中调用。按目标源码核对当前函数原型，文档示例中可能仍保留旧类型名。
- 将每条中断等同于一条消息；应以队列状态为依据，并处理休眠前复查以免丢唤醒。
- Linux mutex 不能约束未参与该锁的 RTOS；跨系统约定、原子性与缓冲区归属仍需明确。

## 自测与参考资料

- 为什么消费者释放 `tail` 也要与生产者获取配对？为什么不能先归还再读取？
- 非一致性共享区中只刷 payload 为什么不够？内存屏障能否替代 Cache Clean？
- remoteproc、RPMsg、Virtqueue、Mailbox 和 OpenAMP 各解决什么问题？
- 丢弃 ACCEPTED、延迟 DONE、重放旧会话响应，分别观察模型如何处理；增加“队列满”和非法长度测试。
- 先验证 READY/ping-pong，再测长度非法、满队列、通知合并、单侧重启；记录 RTT、抖动、深度和丢弃数。

参考：[Linux 6.6 RPMsg](https://www.kernel.org/doc/html/v6.6/staging/rpmsg.html)、[remoteproc](https://www.kernel.org/doc/html/v6.6/staging/remoteproc.html)、[环形缓冲区](https://www.kernel.org/doc/html/v6.6/core-api/circular-buffers.html)、[内存屏障](https://www.kernel.org/doc/html/v6.6/core-api/wrappers/memory-barriers.html)、[Mailbox](https://www.kernel.org/doc/html/v6.6/driver-api/mailbox.html)、[OpenAMP](https://openamp.readthedocs.io/en/latest/open-amp/README.html)。框架说明以 Linux 6.6 为基线，OpenAMP 需另核对平台版本；本次未做跨核实机验证。

[返回 RK3588 学习导航](/notes/rk3588/)
