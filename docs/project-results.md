# 项目专题维护

首页、项目总览与各专题通过 `lib/portfolio.js` 共用一份项目目录和实验数据。正常构建只读取博客仓库，不连接 GitHub，也不运行其他项目的程序。

| 文件 | 维护内容 |
| --- | --- |
| `source/_data/homepage.yml` | 项目顺序、入口、仓库、原有锚点、封面和简介 |
| `source/_data/rk3588.yml`、`source/_data/rag.yml`、`source/_data/fighting.yml` | 实验条件、章节、图注、案例、文档相对路径与附加记录 |
| `source/_data/measurements.json` | 从两个仓库提取的提交号、逐步日志、复评分数、计时与监控数据 |
| `source/_data/netcode.json` | Fighting 的资料提交、实测版本、回归统计、回环与虚拟网络实验 |
| `templates/projects/` | 实验解读、交互示意、表格与资料入口 |

## 更新流程

确认对应仓库的 `HEAD` 是要引用的公开提交，脚本忽略未提交文件。更新 VisionTrack 与 Model Lab 时，用以下命令，路径按实际位置替换。

```sh
python3 tools/sync_project_results.py ../YOLO26-RK3588 ../agentic-rag-workbench
git diff -- source/_data/measurements.json
python3 tools/sync_project_results.py ../YOLO26-RK3588 ../agentic-rag-workbench --check
```

第一条命令只写实验数据。`--check` 只读核对数据、两张架构原图、已选工作台 PNG 和 RAG 笔记中的实验图。更换图片时检查是否包含私人路径、身份信息或未公开资料，确认适合公开展示后再复制。按下表刷新需要的 WebP 预览，核对页面上的尺寸、图注与替代文本。

Fighting 单独同步。先核对 `docs/PERFORMANCE.md` 标明的运行版本和 `docs/results/` 的原始记录。更新 `netcode.json` 后按新提交检查正文、同帧对照和截图。只读校验会比较实验数据和架构原图。

```sh
python3 tools/sync_fighting.py ../Fighting
git diff -- source/_data/netcode.json
python3 tools/sync_fighting.py ../Fighting --check
```

| 仓库文件 | 博客位置 | 页面使用 |
| --- | --- | --- |
| Fighting 的 `docs/fighting-architecture.png` | `source/assets/fighting/` | 960、1672 宽的 WebP 预览 |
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

### Fighting 的证据边界

- 版本对比只读 `capacity-v6.json` 和 `capacity-v7.json` 的同房间数 `udp` 组。分位数先按轮算再取中位数，峰值与超期看最差一轮。独立进程从启动计时，分别看 `stagesMs.work` 与 `stagesMs.completion`。复跑计数和报告分开写，按实际采样的 tick 数保留分母。
- `record.json` 是订阅附帧。`disk-initial`、`disk-sync`、`disk` 是三种固定写入实现，录像完整性检查只加这三组，排除初测。三千份同报文校正对照来自报告里的预测回归段落，九组虚拟链路和时钟开关扫描分别读取各自的 JSON。
- `v7-arena.png` 与 `v7-debug.png` 是在 `811babc` 的本机回环双客户端上采集的项目配图。临时客户端用移动和开火脚本替代键盘，交给原有会话模拟。权威帧 182 时用同一份显示快照和 HUD 数据调用两次 `RenderFrame`，仅切换调试开关，通过 SDL dummy 软件窗口读取画面。没有对单次面板数字做性能推断。重新取图时核对两个面板的局号、帧号、人物、弹道及文字，更新专题与渲染笔记的对应描述。不要提交日志、录像或临时客户端。

## 验收

按[仓库验收清单](../AGENTS.md#验收与交付)完成构建、站内检查和浏览器复核。重点检查原图按需加载、缩放与焦点恢复、图表读数、窄屏表格和关闭脚本后的阅读路径。
