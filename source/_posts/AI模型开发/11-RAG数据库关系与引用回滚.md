---
title: "RAG 索引一致性与引用回滚"
date: 2026-07-13 18:16:25
updated: 2026-12-29 11:04:32
source_updated: 2026-12-30 08:24:19
categories:
  - "学习"
  - "AI 模型开发"
permalink: /notes/ai模型开发/数据库关系/
series: "AI 模型开发"
series_order: 11
description: "从切片 ID 差集定位 MySQL 与 LanceDB 不一致，验证引用写入失败后的事务回滚与重建边界。"
mermaid: true
---

项目里有个很小的回归用例。文档 7 在 MySQL 有两个片段，LanceDB 里也有两行，文档还标着 `indexed`。只要把两边的 ID 打出来，问题就很清楚了。

| 切片 ID | MySQL 正文 | LanceDB 向量 | 查询时会发生什么 |
| ---: | --- | --- | --- |
| 10 | 有 | 有 | 能用向量找到正文 |
| 11 | 有 | 缺 | 这段文字没有对应的检索入口 |
| 99 | 缺 | 有 | 命中后无法补回原文 |

两边各错了一条，计数恰好相等。[一致性测试](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/test_lancedb_maintenance.py)用替身构造这个状态，断言系统报告 `degraded`，同时列出 `missing_chunk_ids=[11]` 和 `orphan_chunk_ids=[99]`。我把这个例子放在表关系前面，因为它决定了排障时要保存哪些标识。

## 从一条回答往回追

我先拿到回答消息 ID，沿引用找到片段，再回到文档和拥有者。真实的表比图上多，这里只画核对证据必经的关系。

```mermaid
flowchart TD
    S["会话"] --> M["回答消息"]
    M --> C["引用"]
    C --> K["片段正文"]
    C --> D["来源文档"]
    K --> D
    D --> I["索引记录"]
    K -.-> V["LanceDB"]
    classDef default fill:#f4f7fb,stroke:#8ba8d8,color:#0b0e14
    linkStyle default stroke:#075cff
```

实线沿 MySQL 记录查找，虚线要拿片段 ID 去 LanceDB 另查一次。排查时要分清以下四组标识。

| 想找的东西 | 使用的标识 | 容易用错的字段 |
| --- | --- | --- |
| 某次回答的出处 | `citations.message_id` 指向助手消息 | 提问消息 ID 用于对照请求指标 |
| 原文片段 | `doc_chunks.id` | `chunk_index` 只在本篇文档内唯一，从 0 开始 |
| 后台任务 | `tasks.celery_task_id` | `tasks.id` 是数据库内部整数主键 |
| 某次工具调用 | `run_id` 与 `step_id` | SSE 事件号只描述这条流读到哪里 |

文档在同一用户下按 `(user_id, sha256)` 去重。两个人持有内容相同的文档是允许的。相同摘要无法证明访问权限，必须沿会话和文档核对所属用户。

### 两个外键各自合法，组合仍可能错误

假设文档 1、文档 2 都存在，片段 4 属于文档 2。一条引用填 `doc_id=1`、`chunk_id=4`，单列外键可以分别找到父行，却拼出错误的出处。当前引用表有这两个单列外键，核对引用还需要检查切片所属文档。项目另一个位置已有更强的约束，`agent_tool_calls` 用 `(run_id, step_id)` 组合外键防止工具挂到其他运行的步骤上。

我会用只读查询检查指定会话。以下示例中的会话 3 和下文的文档 7 是排障用的占位 ID，应换成测试环境里实际得到的值。

```sql
SELECT m.id AS answer_id, c.doc_id, c.chunk_id,
       k.doc_id AS actual_doc, d.user_id AS owner_id
FROM sessions s
JOIN messages m ON m.session_id = s.id AND m.role = 'assistant'
JOIN citations c ON c.message_id = m.id
LEFT JOIN doc_chunks k ON k.id = c.chunk_id
LEFT JOIN documents d ON d.id = c.doc_id
WHERE s.id = 3
  AND (k.id IS NULL OR d.id IS NULL
       OR k.doc_id <> c.doc_id OR d.user_id <> s.user_id);
```

我用[项目测试里的表结构](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/test_current_schema.py)在内存 SQLite 里跑了一次。会话属于用户 7，我给同一条回答放了三条引用。正确的那条没有被选中，另外两条都查到了。一条指向文档 7，片段却属于文档 8。另一条的片段和文档都指向 9，文档的主人却是用户 8。这里验证的是查询条件，线上 MySQL 的索引开销要单独看执行计划。

正常数据应返回空集。这个查询从已有引用出发，所以也有盲区。整组引用已经被删除时，它同样返回空。需要再查回答当时的 `request_metrics.citation_count`，并按请求对应的提问 ID 对照历史记录。

## 上传、解析、可检索是三件事

正常入库时 `documents.status` 可以一直是 `uploaded`。进度看 `documents.index_status`，常见路径为 `not_indexed → parsing → parsed → indexing → indexed`。其中 `parsed` 只表示正文已经切好。

1. 网关保存文件并提交解析，Worker 读同一份文件，把正文写入 `doc_chunks`。解析任务把向量化子任务的 ID 记到元数据里，确认派发后才报告成功。
2. 子任务按 `chunk_index` 顺序取回文本，编码后检查向量行数，再写 LanceDB。相同文档的旧向量要随本次合并清理，否则旧文本仍会占据候选位置。
3. MySQL 记录索引类型、模型标识、向量维度、切片数和就绪状态。查询还会校验这些条件。切片与向量跨越两个存储系统，任一侧的成功都不能替另一侧作担保。

```sql
SELECT d.id, d.status, d.index_status, d.error_message,
       i.index_type, i.status AS index_meta, i.dimension, i.chunk_count,
       (SELECT COUNT(*) FROM doc_chunks k WHERE k.doc_id = d.id) AS stored
FROM documents d
LEFT JOIN document_indexes i ON i.doc_id = d.id
WHERE d.id = 7;

SELECT id, celery_task_id, type, state, progress, error
FROM tasks
WHERE entity_type = 'document' AND entity_id = 7
ORDER BY id DESC LIMIT 10;
```

把任务另查一次，是为了避免一份文档的多个任务和多个片段在连接后相乘。接着在受控的内部服务上查 `GET /internal/lancedb/status?doc_id=7`。指定文档后才能核对这份文档的具体差集。只看到服务健康或全表总数相等，还不能判断这段正文是否可用。

### 队列没有确认时先找子任务

[任务交接测试](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/test_ingest_handoff.py)分别覆盖创建子任务失败、提交失败和父任务更新进度失败。创建记录失败，父任务不能宣告成功。消息发出后丢了确认，Worker 却可能已经开始执行。此时应先按原任务 ID 回查数据库、队列和文档状态，尤其留意 `submission_unconfirmed`。盲目重新上传会引入第二次执行，还会让原来的失败现场更难还原。

## 回答和证据能一起提交，跨库索引怎么办

[保存回答的实现](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/modules/chat/repo.py)把写助手消息、插入引用和更新对应提问状态放在一个事务里。[故障测试](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/test_answer_persistence.py)在 SQLite 测试库给引用插入加了一个拒绝写入的触发器，并核对事务边界。

| 测试结束时 | 提问状态 | 新助手消息 | 新引用 |
| --- | --- | ---: | ---: |
| 正常提交 | SUCCESS | 1 | 1 |
| 引用插入被拒，本次事务回滚 | PROCESSING | 0 | 0 |

第二行是回滚时刻的状态，外层仍可继续做失败处理。这个用例验证消息和引用能共同撤销，真实 MySQL 的隔离级别、锁等待和跨库失败需要另外联调。流式接口只有在提交成功后才应发送 `done`，[断线与恢复测试](/notes/ai模型开发/rag工程实践/25-网关与流式恢复/)会进一步检查浏览器收到什么。

LanceDB 与 MySQL 之间没有共用这笔事务。我会先冻结测试文档的写入，保存任务错误和两边 ID 差集，确认是哪一侧出错，然后选择修复范围。

- **只换编码器** 时可以复用有效的 `doc_chunks`，隔离新旧向量表并重建。核对模型、维度、差集和已知问题的实际命中后再切流量。
- **更换切片规则或原文** 时要先留存文档版本和引用原文。当前[重新解析实现](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/modules/ingest/service.py)会删除旧片段，外键级联删除相关引用。原回答可能还在，旧出处却已经无法打开。需要长期追溯的问答应另存证据快照，这属于额外的版本管理设计。

这一点也决定了我怎样做对照实验。只改向量模型，可以沿用原来的片段标注。改了切法，就要按原文证据位置重新映射，不能拿新的 `chunk_index` 去解释旧回答。

```bash
python -m pytest -q tests/test_answer_persistence.py tests/test_ingest_handoff.py \
  tests/test_task_submission.py tests/test_lancedb_maintenance.py \
  tests/training/test_retrieval_index_compatibility.py
```

完整字段和迁移关系见[项目数据关系说明](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/数据库关系.md)与[基础表结构](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/db/init.sql)。实际跟一次上传任务可从[运行与验收步骤](/notes/ai模型开发/deep-research-report/)开始。
