---
title: "从入库到引用，怎样分层验收？"
date: 2026-07-13 18:04:10
updated: 2026-12-29 11:08:47
source_updated: 2026-12-30 08:24:19
categories:
  - "学习"
  - "AI 模型开发"
permalink: /notes/ai模型开发/deep-research-report/
series: "AI 模型开发"
series_order: 22
description: "按依赖层次检查 Model Lab 的离线测试、服务启动、两阶段入库、问答回读和断线恢复。"
---

我给第一次联调定的终点很具体。把一份只有几段话的《交付手册》上传进去，等它真的能搜到，问一次“谁负责验收”，得到“青山组”。刷新会话，还能从同一条回答点回这句话。最后再问一个手册没有交代的问题，看系统有没有编造答案。

这一路涉及数据库、队列、模型、C++ 网关和浏览器。为了避免某一步失败后重装整套环境，我会先做离线检查，再逐个接上真实依赖。下文命令均从 [Model Lab 的 model_lab 目录](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/README.md)执行，依据版本 `c3d5d6b`。

## 先划清哪些测试会写数据

| 检查 | 依赖 | 能证明什么 |
| --- | --- | --- |
| 切片、排名复算、评分器 | 示例文档与历史 JSON | 输入和统计方法可复查 |
| Python、前端和网关回归 | 开发依赖、临时库和本机回环端口 | 异常处理、协议和状态变化符合断言 |
| 上传与检索 | 独立 MySQL、Redis、Worker、文件目录和编码器 | 文件可读、任务能消费、向量能回表 |
| 真实问答与 Agent | 再加支持对应协议的生成模型 | 能产出回答，保存引用并回读 |
| 持续压测 | 可控请求集与隔离的服务资源 | 在给定输入和并发下的延迟、吞吐和错误 |

准备专用的测试数据库、两条 Celery 连接配置、上传目录、LanceDB 目录和表名。写入式步骤会保留用户、文件、会话和消息。若生成端接外部服务，下面的小例子也可能产生费用，使用公开样本并确认数据范围。不要把业务文档或密钥放进测试报告。

### 先排除代码层的问题

按[开发环境说明](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/environment.md)装好应用与相应训练测试依赖。仓库的 [pytest 配置](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/conftest.py)阻止测试直接连接真实 PyMySQL 与 Redis TCP 客户端，部分用例使用 SQLite、临时 LanceDB 和本地 HTTP 服务。检查输出时展开跳过原因，尤其是可选包和真实分词器。

```bash
python -m pytest -q -rs tests
npm --prefix application/frontend ci
npm --prefix application/frontend test
npm --prefix application/frontend run build
```

网关需要 C++17、CMake、libcurl，以及编译时启用 MySQL 和 Redis 的 Drogon。能找到 `DrogonConfig.cmake` 只说明发现了一个安装包。我遇到过 HTTP 版本可以正常被找到，项目却在检查数据库驱动时停止配置。应查实际链接的 triplet 和导出依赖，换到完整的安装前缀后使用新的构建目录。

```bash
cmake -S application/gateway -B build/gateway \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=ON
cmake --build build/gateway --parallel 4
ctest --test-dir build/gateway --output-on-failure
```

四个 CTest 目标覆盖基础约定、上传、流式上游和 Agent HTTP 通路。测试过分包也只说明那一层成立，生产连接经过代理时还要检查事件是否被缓冲。

## 再让三个服务和工作台看到同一份配置

[进程管理脚本](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/scripts/README.md)依赖 Linux、Bash 4 以上、`setsid`、`flock` 和 `/proc`。先从项目根的 `.env.example` 准备自己的 `.env`，核对终端里已有的导出值，后者优先。模型和业务应用分环境，避免 vLLM 的 CUDA 与 Torch 依赖影响 API 和 Worker。

1. **数据库与队列。** 检查实际连接的库名、权限、Broker 和结果后端。核对当前表结构与 001–007 迁移。已有库先检查版本，初始化脚本只在确认过的目标执行。
2. **生成服务。** 选 `LLM_PROVIDER=api` 时核对兼容地址、模型名和工具协议。选 `local` 时在独立终端先运行 `bash scripts/start_vllm.sh`，确认模型就绪。管理脚本不负责把这份模型常驻起来。
3. **检索服务。** API 和 Worker 共用编码约定。先核对模型标识、维度、查询前缀、归一化和 LanceDB 表。真实问答检查用 `CHAT_ENABLE_MOCK_FALLBACK=false`，并保留重排器是否降级的记录。
4. **网关与目录。** 网关和 Worker 必须能读同一份上传文件。换容器或换主机时先检查挂载路径。若网关编译到了其他位置，导出实际的 `GATEWAY_BUILD_DIR`。

在准备好的隔离环境中启动。第一行会写入数据库，已有当前结构的测试库可跳过它。

```bash
bash scripts/init_db.sh
START_FRONTEND=true bash scripts/start_all.sh start
bash scripts/start_all.sh status
curl -fsS http://127.0.0.1:8080/health
```

默认工作台端口 5173，Drogon 网关 8080，Python 服务 8000。健康接口分别检查 MySQL、Redis 和 Python。Worker 的进程还在，不表示它正在消费正确的队列。下一步要发一个真正的任务。

## 一份文档，两次轮询

从[演示材料](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/workbench.md)复制《交付手册》示例，保存成 UTF-8 的 `交付手册.md`。在工作台设置里建立测试用户，再到文档库上传。保存返回的 `doc_id` 和 `task_id`。

| 观察点 | 通过条件 | 未通过时先查 |
| --- | --- | --- |
| `POST /v1/documents` | 收到可追踪的文档与任务编号 | 文件保存路径、请求体大小、回执内容 |
| `GET /v1/tasks/{task_id}` | 解析成功且取到 `data.meta.embedding_task_id` | 文件能否读到、是否有正文、是否确认派发 |
| 换成子任务编号继续轮询 | 向量化成功 | 编码器加载、模型目录、维度和向量写入 |
| `GET /v1/documents/{doc_id}` | `index_status=indexed` | 索引元数据与切片状态 |
| 一条已知查询 | 能找回“青山组”所在的原文 | 用户范围、片段 ID、重排和截断 |

父任务的 `timings_ms` 里有 `text_extract_ms`、`chunking_ms`、`chunk_insert_ms`。正常子任务保留这三项，再增加 `embedding_ms`、`index_ms`。把两份计时直接加起来，会把解析算两遍。只重建已有片段时应当只有后两项。

还有两个容易混用的时钟。`ingest_runtime_ms` 计第二阶段实际工作，`ingest_ready_ms` 从文档创建算到索引就绪，包含等待。给一篇旧文档重建时，后者还含文档已有的年龄。想看重建耗时要记录这次作业自己的开始和结束时间。

### 上传失败时先保留现场

- 出现 `submission unconfirmed`，先按原任务、文档或消息编号回查。请求超时可能发生在队列已接收、网关还没拿到有效回执之间。直接重试有重复执行的风险。
- 同一用户重复上传相同内容可能得到 409。先找原文档的状态，不要为通过一次演练去删除带历史引用的资料。
- 文件校验默认 100 MiB，网关请求体模板为 `100M`。multipart 还带边界和其他字段。接近上限时，先确认哪一层拒绝了请求。网页导入又有独立的 5 MiB 响应限制。

详细交接与数据修复见[数据库关系复盘](/notes/ai模型开发/数据库关系/)和[容量说明](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/rag_ingest_retrieval_capacity.md)。

## 用四次提问检查四种不同的错误

| 操作 | 我会核对的结果 |
| --- | --- |
| 限定文件做普通检索问答，问谁负责验收 | 答青山组，引用全部属于刚选的文档，刷新后仍能读到 |
| 用异步任务询问发布检查 | 能找到单元测试、检索效果复测、文档核对和两人签字，任务与最终助手消息对应 |
| 新会话用 Agent 同时问日期和两种备份周期 | 有成功的搜索记录，逐项复核日期和增量、全量时间，再核对历史引用 |
| 回到限定文档问验收预算 | 明确材料没有给金额。再问“日期和预算”时，应给出可确认的那一部分 |

异步提交返回的 `message_id` 指提问，任务元数据里的 `assistant_message_id` 才指回答。Agent 再保存 `run_id` 查每步工具和实际执行结果。普通流和 Agent 流分别断开一次，按[续传约定](/notes/ai模型开发/rag工程实践/25-网关与流式恢复/)接回，核对相同提问没有多生成一条回答。

### 自动化能替我检查到哪里

下面的命令会再创建一套测试记录。使用隔离环境和独立测试用户，避免干扰刚才会话的观察。

```bash
TOP_K=3 QUERY_TEXT='首期验收由哪个小组负责？' \
  bash scripts/start_all.sh e2e ./交付手册.md
```

[端到端脚本](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/scripts/e2e_all.sh)检查用户、文档归属、任务、索引、唯一成功回答和引用，还用第一条引用对应的片段再做一次内部检索。这个方法能发现数据库或引用回查链路断开。若系统最先引用的就是错段，成功把它找回来依然可能通过。前面那张手工判定表仍然有必要。

结束后用 `bash scripts/start_all.sh stop` 停止本次由管理脚本启动的服务。单独运行的 vLLM 由原终端管理。保留版本、请求编号、配置摘要、错误类型和已去敏的报告，方便下一次只替换一个变量复测。

## 这份记录验证到了哪一层

| 来源 | 实际范围 |
| --- | --- |
| [项目版本的验收记录](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/README.md) | 672 项 Python、11 项前端、4 项 C++。属于仓库原有记录 |
| 本次整理时的本地复核 | macOS arm64、Python 3.12、Node 24。排除 Linux 进程管理测试文件后 647 项 Python 通过，前端 11 项通过 |
| C++ 单模块复核 | 原始中继测试与 99 档分包输入通过。当前 Drogon 缺少 MySQL、Redis 支持，完整网关另需对应构建环境 |

本地针对性复跑使用 `python -m pytest -q -rs tests --ignore=tests/test_stack_scripts.py`。这台机器没有完整验证 25 项 Linux 脚本用例，也没有用业务库、GPU 权重或付费端点重跑整套联调。两阶段训练和推理数字采用原实验记录。希望从结果回到实现，可回看[项目路线与证据索引](/notes/ai模型开发/开发进度记录/)。
