---
title: "Agent 的四条引用，哪两条支持回答？"
date: 2026-12-29 10:54:59
updated: 2026-12-29 10:59:17
source_updated: 2026-12-30 08:24:19
categories:
  - "学习"
  - "AI 模型开发"
permalink: /notes/ai模型开发/rag工程实践/24-agent工具与引用/
series: "AI 模型开发"
series_order: 24
description: "根据交付手册问答的工具记录，核对搜索范围、计时、步骤预算与四条引用的实际证据。"
---

> 请检索《交付手册》，织云项目的验收时间、负责小组和数据备份策略分别是什么？

这是 [Model Lab 工作台记录](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/images/workbench/agent.png)里会话 18、运行 8 的原问题。页面显示 4 条引用、6 个节点，最后一个事件的编号却是 9。要判断它答得怎么样，我把原始材料、工具返回和数据库里的最终消息分开检查。

## 先给回答逐项找证据

[工作台示例](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/workbench.md)公开了《交付手册.md》的内容。复核时，把一个长问题拆成能够逐项判定的事实，少掉一个“首个”就会改变整条备份计划。

| 需要回答 | 手册中能核对的事实 | 我的核对重点 |
| --- | --- | --- |
| 首期验收 | 2026 年 12 月 18 日 | 日期和验收阶段都对应 |
| 负责方 | 青山组 | 没把工作台的用户名称当作责任方 |
| 增量备份 | 云舟七号，每周三 19 时 | 对象、星期、时刻和类型齐全 |
| 全量备份 | 同一服务，每月首个周日 8 时 | 区分每周与每月，保留“首个” |

前两个字段能回到手册的同一句话，后两个字段在另一段。界面还显示《模型验收说明.txt》和《检索实验记录.csv》。从这张记录只能看到另外两个来源的文件名，无法据此认定它们也支持这四项事实。复现时只上传手册就可以核对答案，引用的条数和顺序会随切片和文档范围变化。

这也暴露了一个使用差异。把文件名写在问题里，能给模型提供查询线索。Agent 的检索范围仍是会话所属用户的就绪资料。若验收要求**只能使用指定文件**，我会切换到普通检索问答，明确传入该文档 ID，再核对返回的每个 `doc_id`。

## 为什么第一步由后端发起

明确要求查资料的问题，如果让模型自己决定是否使用工具，有时会直接凭已有知识给出一段流畅回答。项目在调用回答模型之前先走[意图判断](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/agent/intent_router.py)。我用三类问题检查这道边界。

| 输入 | 预期行为 | 牺牲了什么 |
| --- | --- | --- |
| 检索手册中的交付日期 | `rag` 路线在工具可用时强制查一次原问题 | 判断错了会白做一次检索 |
| 当前有哪些资料 | `agent` 路线允许列目录，移除正文搜索 | 若漏判后半句的内容需求，模型不能自行补搜 |
| 继续解释刚才的模块 | 规则无法确定时请求轻量分类，失败则 `fallback` | 多一次模型等待，降级后的执行路径也会变化 |

`agent` 路线从工具声明和执行白名单两边移除 `knowledge_search`。仅在提示词里写“不要查正文”，模型仍可能构造调用。其他只读工具分别负责列出就绪资料、读取文档元数据、回查助手消息的引用。它们从会话绑定用户，模型不能自己选择另一个用户。

这里控制的是能否调用搜索。项目另有一组把问题分配给大小模型的训练实验，两条路径的输入、标签和失败成本都不同，见[意图路由的反例](/notes/ai模型开发/rag工程实践/26-意图路由评测/)。

### 为什么会话里已有答案，还要重新取证

回答模型可以读用户记忆、会话摘要、近期对话和当前问题。近期默认最多取最后 8 条合格消息，一问一答通常占两条。当前问题只放一次，失败、尚未完成或时间更晚的消息会被过滤。摘要由 Celery 异步更新，本轮使用已经保存的版本。

这能减少重复交代背景，也会把旧结论带到新问题里。追问“刚才这句话出自哪一段”，应按助手消息 ID 查 `list_message_citations`。改问“最新版手册什么时候验收”，就要重新读当前文档。会话摘要适合恢复用户在谈什么，原文才能确认日期有没有变。

## 展开一次 knowledge_search

[搜索工具](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/agent/tools/local/knowledge_tools.py)保留原问题，再生成关键词和领域词扩展，去重后最多四路，逐路执行。每路可经历向量召回、回表和重排。对于口语化问题，这样可以让关键词更集中，也会重复计算部分相似候选。

我按三个层次查日志。

1. 看 `query_rewrite` 的计划路数、成功路数和错误。某一路失败时仍可能从其他路线获得证据。只看最终命中数会漏掉这些失败。
2. 看每条命中的 `matched_queries` 和 `retrieval_routes`，再回查[原始召回和重排位置](/notes/ai模型开发/rag工程实践/23-检索与重排/)。只有第 0 路开启检索监控记录，顶层检索指标取第一条成功路线。需要整次调用耗时，就看 `tool_result.latency_ms`。
3. 看成功工具观察里的 `doc_id` 和 `chunk_id`。执行器按这一对标识第一次出现的顺序去重。工具正文默认保留前 800 字符，引用摘要保留前 300 字符，必要时还要回查原文。

响应里的 `retrieval` 描述最后一次带检索详情的成功调用，`citations` 却能累计多次成功搜索。两处数字不同不一定有错误。真正需要调查的是引用里的文档不在允许范围内、证据被截断，或关键结论根本找不到原句。

## 六个界面节点为什么对应九号事件

[交互回放](https://chutianduan.github.io/projects/rag/#rag-agent)按界面的六行展示。路由、工具结果、生成、接收正文、确认保存和传输完成是读者看到的进度。[前端处理](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/frontend/src/hooks/useAgentTrace.ts)会把同一工具的调用和结果汇在一起，不能据此推算模型调用了六次。

| 本次记录 | 数值 | 计时范围 |
| --- | ---: | --- |
| 搜索工具 | 546 ms | 整次工具调用，可能包含多路搜索 |
| 生成答案 | 2,032 ms | 这次模型决策的耗时 |
| 完成事件 | 2,765 ms | Python 本轮业务开始到回答保存完成 |

三者相减余 187 ms。没有更细的分段，就无法分摊给记忆读取、路由、跟踪记录或提交。2,765 ms 也没有覆盖完整的浏览器往返和渲染。它是一次演示记录，不能当成延迟分位数。

[流式服务](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/agent/streaming/agent_streaming_service.py)先等回答和引用完成提交，再把非空正文整段放进 `delta`，之后发 `final` 和 `done`。这次对应事件 7、8、9。界面在第 8 个事件确认保存，后端在第 7 个事件发出前就已完成写入。看到实时工具进度，并不代表已经收到回答的第一个字。

## 给循环加预算以后，仍要检查失败路径

后端默认预算为三步，从 0 计数。强制搜索占第一步，剩下两次常规模型决策。一次决策可以包含多个工具，按顺序执行并用 `tool_call_id` 关联结果。预算耗尽还在请求工具时，允许再调用一次禁用工具的模型做收尾，因此记录里的 `steps_used` 可以是 4。

[编排器测试](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/test_agent_orchestrator.py)里，我最在意下面四类断言。

- 搜索成功却没有证据时，应能说明材料不足。空列表和工具执行异常要分开记录。
- 相同工具和规范化参数重复出现时，只做一次查询，后一次记为 `duplicate_tool_call`。节省重复开销的代价是同一轮无法靠原样重试获取刚更新的数据。
- 参数损坏时只保存一次失败记录，不能实际调用工具。工具超时后丢弃迟到结果，底层同步线程可能仍在执行，需要额外关注资源占用。
- 工具失败后运行仍可能成功结束。还要检查回答是否承认缺证据，最终消息和引用是否真的写入。

```bash
python -m pytest -q tests/test_agent_orchestrator.py tests/test_agent_trace_service.py \
  tests/test_agent_streaming_service.py tests/test_answer_persistence.py
```

有真实服务时，从 JSON 结果的 `data.run_id` 或 SSE 的 `done.meta.run_id` 读取编号，依次查 `/v1/agent/runs/{run_id}` 和其下的 `/steps`。最后在 `/v1/sessions/{session_id}/messages` 用 `meta.agent_run_id` 找到同一条助手消息，逐条回看来源。这一步能区分执行轨迹结束与[消息真正提交](/notes/ai模型开发/数据库关系/)。连接正好在两者之间中断时，处理步骤见[网关与流式恢复](/notes/ai模型开发/rag工程实践/25-网关与流式恢复/)。
