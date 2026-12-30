---
title: "两阶段 LoRA 训练与检查点选择"
date: 2026-07-13 18:24:47
updated: 2026-12-29 10:59:17
source_updated: 2026-12-30 08:24:19
categories:
  - "学习"
  - "AI 模型开发"
permalink: /notes/ai模型开发/知识点学习/句子嵌入模型/lora微调训练/
series: "AI 模型开发"
series_order: 6
description: "用 KaLM 两轮训练的原始曲线复核验证选点、显存和训练开销，检查导出适配器是否真的可加载。"
---

第二轮一共更新了 9,677 步。我把训练损失曲线和验证记录叠着看，发现第 3,000 步之后损失还在下降，验证集上能排对的三元组却开始变少。要决定哪个版本值得接入检索服务，先要弄清训练、选点和独立复评各自在量什么。

## 第一轮让模型学会区分，第二轮换掉容易的题

基座用 KaLM-Embedding-0.5B。第一轮用 BM25 给出的正负例，让查询靠近标注正文。等它能处理大部分指定负例，再用第一轮选出的模型去训练语料中找相似却容易混淆的文档，和原始样本一起继续训练。保留旧样本是为了让第二轮仍能看到原来的距离关系，代价是每轮要算更多三元组。

[训练入口](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/training/retrieval/train.py)在 Sentence Transformer 的首个模块中取得底层模型。没有适配器时注入 LoRA，发现已有适配器就从原权重继续学习。第二轮以第一轮的 `final/` 为起点，重新开始计步。看日志时，两个第 3,000 步属于不同的训练任务。

### 一次更新在改变什么

对于输入维度 $d_i$、输出维度 $d_o$ 的线性层，冻结原权重 $W_0$，用两个小矩阵学习增量。省略训练时的 dropout，前向可写为

$$
y=W_0x+\frac{\alpha}{r}BAx
$$

$A$ 把输入降到秩 $r$，$B$ 再投影回输出维度。项目两轮都用 $r=32$、$\alpha=64$、dropout 0.05。以一个假设的 1,024 × 1,024 线性层举例，原矩阵有 1,048,576 个参数，两个增量矩阵合计 65,536 个。这个比例只针对例子中的一层。

冻结基座可以节约其梯度和优化器状态，前向仍然要读基座，反向也需要中间激活。当前实现显式检查可训练的 LoRA 参数，把参与训练的增量参数保留为 FP32。混合精度训练不能理解成驻留在显存里的每个张量都只有两字节。

### 为什么调整 margin 后损失不能直接比

余弦距离取 $1-s$。三元组损失要求正例相似度比负例至少高出 $m$。

$$
\mathcal{L}=\max\left(0,\,m-s(q,p)+s(q,n)\right)
$$

举一个固定输入的例子。若正例分 0.70，负例分 0.58，两者差 0.12。第一轮 $m=0.15$，损失还有 0.03。第二轮 $m=0.10$，即使权重完全不变，损失也会变成 0。再加上[混合负例的构成](/notes/ai模型开发/知识点学习/句子嵌入模型/数据处理与数据集评估/)不同，直接把两轮的最终损失相除，没法得到可解释的能力提升。

## 两张 3090 上的实际训练预算

[历史报告](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/docs/retrieval_training.md)记录两次训练均用两张 RTX 3090、FP16、最大长度 256 token、种子 42。这里的 step 是一次优化器更新，单卡峰值取两张卡中较高的一张。

| 条件或开销 | 第一阶段 | 第二阶段 |
| --- | ---: | ---: |
| 三元组数 | 84,668 | 309,663 |
| 训练轮数 | 2 | 1 |
| 每卡批量 × 累积 × 卡数 | 4 × 4 × 2 | 8 × 2 × 2 |
| 有效批量 | 32 | 32 |
| 学习率 | 0.0001 | 0.00003 |
| margin | 0.15 | 0.10 |
| 优化器更新 | 5,292 步 | 9,677 步 |
| 训练用时 | 3 时 31 分 54 秒 | 3 时 38 分 14 秒 |
| 峰值已分配 / 预留 | 6.08 / 6.33 GiB | 9.97 / 10.15 GiB |

有效批量相同，第二轮每次前向却要处理两倍的样本，显存峰值也更高。梯度累积能用更多前后向换取更小的单次批量。显存不足时可以先减小每卡批量再增加累积，保留有效批量，接着重新测每步耗时。仅靠这两次历史运行无法分离序列长度分布和批量变化各自的贡献。

<a href="/img/notes/学习/AI模型开发/RAG工程实践/图/gpu_memory.png" data-zoom><img src="/img/notes/学习/AI模型开发/RAG工程实践/图/gpu_memory.png" alt="第二阶段两张卡的显存分配、预留与峰值记录" width="1500" height="825" loading="lazy" decoding="async"></a>

## 把相同步数的两条曲线对齐

训练日志比验证日志密。下图是第二阶段的训练损失，横轴为优化步。开头下降很快，后面即使继续训练，波动也会掩盖相邻两点的差别。

<a href="/img/notes/学习/AI模型开发/RAG工程实践/图/loss_curve.png" data-zoom><img src="/img/notes/学习/AI模型开发/RAG工程实践/图/loss_curve.png" alt="第二阶段训练损失随优化步变化，初段下降明显" width="1500" height="825" loading="lazy" decoding="async"></a>

在同一横轴上只取每 500 步一次的周期验证，按 1,727 道留出题计算三元组判对数。下面这张图的纵轴截取了约 0.901 到 0.911 的小范围，视觉上的大幅起伏只有十几道题的差距。

<a href="/img/notes/学习/AI模型开发/RAG工程实践/图/eval_accuracy.png" data-zoom><img src="/img/notes/学习/AI模型开发/RAG工程实践/图/eval_accuracy.png" alt="第二阶段周期验证在第 3000 步达到最高值" width="1500" height="825" loading="lazy" decoding="async"></a>

| 第二阶段步数 | 训练损失记录 | 验证判对 | 与第 3,000 步相差 |
| ---: | ---: | ---: | ---: |
| 500 | 0.0110 | 1,560 | −14 |
| 1,500 | 0.0108 | 1,573 | −1 |
| 3,000 | 0.0083 | 1,574 | 0 |
| 5,000 | 0.0077 | 1,559 | −15 |
| 7,000 | 0.0062 | 1,556 | −18 |
| 9,500 | 0.0063 | 1,559 | −15 |

第一阶段第 3,500 步和第 5,000 步都判对 1,574 题，记录选中第 3,500 步。第二阶段选中第 3,000 步。最后的损失采样点分别为 5,250 和 9,650，和训练结束时的总步数也有差别。[交互曲线](https://chutianduan.github.io/projects/rag/#rag-training)可以逐步查看原始采样点。

### 不需要 GPU 也能复核选点

从 `model_lab/` 读取[工作台日志](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/application/frontend/src/experiments/history.json)，按步数合并同一阶段的损失和验证结果。只在出现验证指标的步上选取最大值，遇到相同值时保留最早的一步。

```python
import json
from pathlib import Path

history = json.loads(Path("application/frontend/src/experiments/history.json").read_text())
metric = "eval_triplet_dev_cosine_accuracy"
n = history["retrieval"]["evaluation"]["num_triplets"]
for run in history["training"]:
    rows = run["log_history"]
    losses = {r["step"]: r["loss"] for r in rows if "loss" in r}
    checks = sorted((r["step"], r[metric]) for r in rows if metric in r)
    best = max(checks, key=lambda item: item[1])
    for step, acc in (best, checks[-1]):
        print(run["name"], step, losses.get(step), round(n * acc))
```

周期验证的最好值为 1,574 / 1,727。导出模型后，独立评测程序给两个阶段都打出 1,573 / 1,727。两个计算流程有一题的差距，没有逐题对齐前我会分别记录。独立复评还会看全候选排序，[相同三元组分数下的排名变化](/notes/ai模型开发/知识点学习/句子嵌入模型/句子嵌入模型/)说明了为什么要加这一步。

## 出训练机前再检查一次权重

`final/` 这个目录名容易给人一种误解，仿佛里面天然是验证最好的参数。当前代码要求启用验证、按步保存并且保存间隔和评估间隔一致，才会走最佳权重恢复。配置错开，最后写出的会是训练结束时的权重。排查时我先看 `best_metric_summary.json` 的 `best_model_checkpoint`，再用新进程重新加载导出目录。

[保存与加载测试](https://github.com/ChutianDuan/agentic-rag-workbench/blob/c3d5d6be4a52d01815cb9701824f6a2def1bd007/model_lab/tests/training/test_retrieval_train.py)用小模型比较最佳检查点和导出文件里的每个适配器张量，再验证第二轮确实修改了权重。它还能检查更换路径后能否找到本地基座。这些测试能抓住“训练完成却部署错文件”的错误，真实检索收益仍要在固定候选池和业务材料上验证。

```bash
python -m pytest -q tests/training/test_retrieval_train.py \
  tests/training/test_retrieval_evaluate.py \
  tests/training/test_retrieval_embedding_service.py
```

如果要单独回答“难负例贡献了多少”，我会从同一个第一阶段检查点出发，固定学习率、margin、批量、更新次数和验证规则，只改变采样来源。当前两轮同时改了这些条件，能支持的判断是第二套完整方案在这批候选上排得更好。进入服务后还要检查[文档与查询使用的编码器版本](/notes/ai模型开发/rag工程实践/23-检索与重排/)。
