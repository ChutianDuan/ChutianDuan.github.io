---
title: "切片实验，搜到标题却找不到答案"
date: 2026-07-13 18:21:47
updated: 2026-12-29 10:59:17
source_updated: 2026-12-30 08:24:19
categories:
  - "学习"
  - "AI 模型开发"
permalink: /notes/ai模型开发/知识点学习/句子嵌入模型/chunk学习笔记/
series: "AI 模型开发"
series_order: 3
description: "用同一份 C++ 手册改变窗口和重叠，比较切片数量、关键词排名、截断与向量存储开销。"
---

我用“智能指针所有权”搜索一份合并的 C++ 笔记。按标题切片后，第一条有标题、关键词和学习目标，第二条是一份建议阅读清单。一直读到第三条，才找到什么时候该用 `unique_ptr`、什么时候该用 `shared_ptr` 的判断依据。三条都包含查询词，能交给模型回答的内容却很不一样。

## 先把生成模型从实验里拿掉

这次只改变切片方式。我在 Model Lab 的 `model_lab/` 目录运行[单文档评测脚本](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/evaluation/benchmark_chunking.py)，输入是仓库自带的 [merged.md](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/data/merged.md)。不加载大模型，不访问知识库，也不加重排，这样每一次排名变化都能回到原文检查。

```bash
python -m evaluation.benchmark_chunking \
  --file tests/data/merged.md --query "智能指针所有权" \
  --strategy both --chunk-size 800 --overlap 100 --top-k 3
```

报告里的 `chunk_index` 从 0 开始，每种切法单独编号。这个脚本用 BM25 给片段打分，中文会拆成单字和相邻双字，参数取 `k1=1.5`、`b=0.75`。下表是同一次运行的结果。

| 切法 | 第 1 名 | 第 2 名 | 第 3 名 |
| --- | --- | --- | --- |
| 固定窗口 | 8，混入前一章的结尾 | 10 | 44 |
| 标题优先 | 27，章节导语 | 26，阅读清单 | 40，所有权选择顺序 |

首条导语只有 140 个字符，其中两行标题都出现了查询词。BM25 会奖励词面匹配，并对长度做归一化。切出一个很短的章节导语，恰好会把标题词集中到一起。只检查关键词是否高亮，很容易把这次召回当成成功。

如果要回答“什么时候共享所有权”，我会先给验收样本写下最低证据要求。至少有一段明确区分独占和共享，且能看出非拥有关系该怎么表达。这样比对两个版本时就能判断检索结果是否足以支持回答。仅凭这一题，无法比较两种策略的整体召回率。

## 一个参数，在两条路径上含义不同

[固定窗口](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/shared/text_chunker.py)先规范化换行和连续空行，再按字符取子串。设正文长为 $L$，窗口为 $W$，重叠为 $O$，每次前进 $W-O$。对非空文本，忽略纯空白段被丢弃的情况，窗口数为

$$
N = 1 + \left\lceil \frac{\max(0,L-W)}{W-O} \right\rceil,\qquad 0\le O<W
$$

原文件有 223,423 字节，解析得到 150,271 个字符，规范化后剩 150,019 个。代入 800 和 100 得到 215 段。把文件字节数直接代入会高估中文材料的行数。把字符当成 token 又会误算编码上限。

[标题优先路径](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/modules/ingest/chunking_service.py)会尝试从 Markdown、DOCX 和 PDF 识别章节，把孤立标题和正文合起来，再按行拆较长的内容。它要保留围栏代码的完整性，单行很长时可选的断点也少。这里的 800 是拆分目标，只有退回固定窗口时才应用重叠。

### 保持窗口 800，只改重叠量

我又跑了三档重叠。总字符按最终每段的 `len` 相加，包含重复计算的部分。最右一列按历史 KaLM 的 896 维 float32 估算裸向量体积，每行占 3,584 字节。

| 切法与重叠字符 | 段数 | 总字符 | 最长一段 | 裸向量 MiB |
| --- | ---: | ---: | ---: | ---: |
| 固定 0 | 188 | 149,858 | 800 | 0.643 |
| 固定 100 | 215 | 171,210 | 800 | 0.735 |
| 固定 200 | 250 | 199,596 | 800 | 0.854 |
| 按标题，三档结果相同 | 522 | 148,901 | 2,851 | 1.784 |

从 0 调到 200，固定窗口多出 62 行，待编码文本多出 49,738 个字符。重复覆盖让横跨边界的一句话更有机会在一个窗口中完整出现，也可能让几乎一样的段落挤满前几名。需要看被截断的答案和重复命中的比例，才能判断这笔开销是否值得。

标题优先产生的向量行数是固定 800/100 的约 2.43 倍，总字符却少了 22,309。向量表主要按行增长，编码工作量还受序列长度、填充和批量影响。这里没有测编码时延、磁盘占用或内存峰值。

### 保持重叠 100，改变窗口

| 目标字符数 | 固定窗口段数 | 按标题段数 | 标题路径超过目标的段数 |
| ---: | ---: | ---: | ---: |
| 400 | 500 | 533 | 115 |
| 800 | 215 | 522 | 24 |
| 1,200 | 137 | 522 | 16 |

把目标从 800 放宽到 1,200，标题路径的段数没动，最长的一段仍有 2,851 个字符。仅看平均值会漏掉这里最需要查的材料。我会优先翻出最长的代码或表格，确认可否按函数、表头和数据行拆开，然后给子段补回所在章节。

## 复跑整个对照组

下面的代码直接调用项目函数，输出原文长度、段数、总字符、最大长度、超限数和前三个命中编号。用新文档重测时，先检查文件格式能否识别标题，避免两条策略都退回固定窗口。

```python
from pathlib import Path
from application.rag.modules.ingest.chunking_service import (
    chunk_text_by_title, extract_text_from_document,
)
from application.rag.shared.text_chunker import simple_chunk_text, normalize_text
from evaluation.chunk_recall import bm25_search

p = Path("tests/data/merged.md")
text = extract_text_from_document(str(p), p.name)
print(p.stat().st_size, len(text), len(normalize_text(text)))
for size, overlap in [(400, 100), (800, 0), (800, 100), (800, 200), (1200, 100)]:
    for mode, parts in (
        ("simple", simple_chunk_text(text, size, overlap)),
        ("title", chunk_text_by_title(text, p.name, size, overlap)),
    ):
        hits = bm25_search(parts, "智能指针所有权", 3, 1.5, 0.75)
        lengths = list(map(len, parts))
        print(size, overlap, mode, len(parts), sum(lengths), max(lengths),
              sum(x > size for x in lengths), [h["chunk_index"] for h in hits])
```

## 片段找到了，证据还要经过两次截取

1. 编码文档时，项目的 `kalm_local` 路径限制为 256 token。若限定条件在片段尾部，它可能没参与向量计算。可以用同一分词器统计被截断的比例，再检查关键词在截断点前后的位置。
2. 把召回内容送进模型时，[上下文组装器](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/rag/modules/retrieval/context_assembler.py)默认只取每段前 1,000 个字符，之后按可见文本去重。开头相同、结尾给出不同例外的两个片段可能只剩一个。复查时要保存实际进入提示词的内容。

对代码手册，我会先从标题路径开始，保留定义和示例的关系。对没有稳定标题的转写稿，固定窗口更容易预计空间开销。决定是否改线上配置前，给同一批问题按原文证据位置重新标注。切法一改，片段编号就变了，复用旧编号会误判。

项目的离线脚本还可以用 `--hybrid` 加上向量、FAISS 和 RRF 排名融合。上面所有结果只使用 BM25。在线系统的 LanceDB、回表和 CrossEncoder 另见[检索与重排实验](/notes/ai模型开发/rag工程实践/23-检索与重排/)，更换切片对历史引用的影响见[索引和引用的生命周期](/notes/ai模型开发/数据库关系/)。[项目容量记录](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/rag_ingest_retrieval_capacity.md)保留了原始 800/100 对照和估算口径。
