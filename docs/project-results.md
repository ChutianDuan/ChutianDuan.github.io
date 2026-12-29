# 项目专题维护

首页、项目总览与两个专题通过 `lib/portfolio.js` 共用一份项目目录和实验数据。正常构建只读取博客仓库，不连接 GitHub，也不运行其他项目的程序。

| 文件 | 维护内容 |
| --- | --- |
| `source/_data/homepage.yml` | 项目顺序、入口、仓库、原有锚点、封面和简介 |
| `source/_data/rk3588.yml`、`source/_data/rag.yml` | 实验条件、章节、图注、案例、文档相对路径与附加记录 |
| `source/_data/measurements.json` | 从两个仓库提取的提交号、逐步日志、复评分数、计时与监控数据 |
| `templates/projects/` | 实验解读、交互示意、表格与资料入口 |

## 更新流程

先在本地准备公开仓库的两个工作副本，确认各自的 `HEAD` 是要引用的提交。脚本读取提交中的文件，忽略未提交的变更。以下命令中的两个路径按实际位置替换。

```sh
python3 tools/sync_project_results.py ../YOLO26-RK3588 ../agentic-rag-workbench
git diff -- source/_data/measurements.json
python3 tools/sync_project_results.py ../YOLO26-RK3588 ../agentic-rag-workbench --check
```

第一条命令只写实验数据。`--check` 只读核对数据、两张架构原图、已选工作台 PNG 和 RAG 笔记中的实验图。更换图片时检查是否包含私人路径、身份信息或未公开资料，确认适合公开展示后再复制。按下表刷新需要的 WebP 预览，核对页面上的尺寸、图注与替代文本。

| 仓库文件 | 博客位置 | 页面使用 |
| --- | --- | --- |
| VisionTrack 的 `handbook/rk3588-dual-camera-architecture.png` | `source/assets/yolo/` | 960、1920 宽的 WebP 预览 |
| VisionTrack 的 `handbook/screenshots/` | `source/assets/yolo/workbench/` | 工作台、视频图提供 900、1536 宽的预览 |
| Model Lab 的 `model_lab/docs/images/model-lab-agentic-rag.png` | `source/assets/rag/` | 960 宽预览和仓库的 1672 宽 `-preview.webp` |
| Model Lab 的 `model_lab/docs/images/workbench/` | `source/assets/rag/workbench/` | 桌面截图与可单独打开的手机截图 |
| Model Lab 的 `model_lab/docs/images/{retrieval,qwen}/` | `source/img/notes/学习/AI模型开发/RAG工程实践/图/` | 按脚本中的 `RAG_PLOTS` 逐张核对。保持 PNG 原图，笔记同步时写入实际宽高 |

预览文件沿用原文件名，后缀写作 `-宽度.webp`。保留全图比例和原始 PNG，浏览器按需加载原图。可用本机已有的 FFmpeg 制作预览，无需将其加入站点构建。

```sh
ffmpeg -i input.png -frames:v 1 -vf scale=960:-2:flags=lanczos -c:v libwebp -quality 95 -compression_level 5 input-960.webp
```

## 复核实验口径

- VisionTrack 先校验 `handbook/results/reference.json` 中的文件摘要。四轮调度、输入对照和六轮量化按组取中位数，帧数按同组运行累计。独立逐帧评分与双路回放分表。长稳运行的全程 P99 按 `run_id` 读取 `matrices.csv`，每分钟数据来自同次运行的 `*-soak.json`。
- WILDTRACK、板级修复和相机交接为独立证据。更新这些记录时同时核对外部仓库版本、数据划分和截图，不将同源双路回放写成两台实摄的测量。
- Model Lab 使用 `model_lab/application/frontend/src/experiments/history.json`。两轮各自计步，损失和学习率每 50 步、训练期验证每 500 步记录。脚本拒绝缺失或重复采样。同一份记录中的 `router` 和 `performance` 分别用于路由分类与双卡并发测试，不能当作检索分数。独立复评在每条查询只有一个标注正例时由命中数计算 Recall，MRR 与 NDCG 保留各自的平均分。
- 手工复核 `model_lab/docs/retrieval_training.md` 的时间、显存、选点和样例，`workbench.md` 的问答及引用，以及 `model_lab/README.md` 的单卡短测。更换提交时重新审阅文中的判断、训练阶段、数值范围与图表刻度。

## 验收

按[仓库验收清单](../AGENTS.md#验收与交付)完成构建、站内检查和浏览器复核。重点检查原图按需加载、缩放与焦点恢复、图表读数、窄屏表格和关闭脚本后的阅读路径。
