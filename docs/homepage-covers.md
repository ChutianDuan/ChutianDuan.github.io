# 首页项目封面

五组封面由内置 Image Gen 生成，作为项目主题的视觉表达；不代表项目运行截图、实际开发板照片、游戏画面或测量结果。页面展示图不额外叠加标注，项目名称、性能数字和交互控件由代码呈现。

资源位于 `source/assets/portfolio/covers/`，每组提供 480×300 和 960×600 WebP，五组共约 300 KiB。首个封面优先加载，其余封面在空闲时以低优先级加载和解码。点击立即切换内容，大图未就绪或加载失败时复用卡片缩略图。RK3588 和 RAG 分别使用 `rk3588-dual` 与 `rag-v2` 文件名。

## 生成提示

共同方向：standalone production project-cover illustration, not a website screenshot; true white studio background, cool neutral materials, soft realistic shadows, a pale blue angular plane, engineering blue `#075cff` functional accents; centered wide composition with comfortable margins; no website UI, captions, branding or invented measurements.

- **rk3588-dual** 的前景为带黑色散热片、金属 USB 接口和网口的板卡。背景中两个街景视角分别框出同一位匿名行人，以蓝色虚线连接两条轨迹。画面不放文字、指标或控件。
- **rag**：蓝色文件夹中的文档突出两段选中文本，经蓝色路径连接两个检索片段，再连接带 `[1]`、`[2]` 引用和来源片段的白色浏览器回答窗口；无显示器底座、标题或额外标注。
- **chat**：三个笔记本连接节点通过蓝色消息路径连接紧凑服务器，右侧终端呈现 `$ ./chat_server`、`> connected`、`> hello`。
- **fighting**：两名原创蓝黑像素风对战角色；下方为帧刻度、关键帧和回退/重放方向箭头，不包含真实游戏或性能数字。
- **screw**：横放的金属六角头螺钉、灰色轮廓线和蓝色长度/宽度尺寸箭头，不显示测量值。

后四张以第一张板卡封面为配色、光影和材质参考，保持同一视觉体系。生产图片不从完整页面截图中裁切 UI。
