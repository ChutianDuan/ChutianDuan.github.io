---
title: 关于
description: 无名的技术方向与工程实践，记录视觉模型部署、C++ 系统开发和验证过程。
date: 2026-01-24 11:00:00
comments: false
sidebar: false
toc:
  enable: false
header: false
portfolio: true
---

{% raw %}
<section class="portfolio-page">
  <section class="portfolio-section">
    <div class="portfolio-section-heading">
      <h1>关于</h1>
      <p>我是无名，主要做视觉模型部署与 C++ 系统开发。这里记录板端推理、检索模型微调和对战服务器的实现过程，也保留测试条件和调试记录。</p>
    </div>

    <div class="portfolio-focus-grid">
      <div><h2>视觉模型部署</h2><p>在 <a href="/projects/rk3588/">RK3588 VisionTrack</a> 中，用 YOLO26 和 ByteTrack 分别跟踪两路画面中的行人，再用 OSNet 提取外观特征，让匹配的轨迹共用一个全局 ID。<a href="/notes/rk3588/">板端笔记</a>记录了从设备驱动到图像缓冲和 NPU 推理的过程。</p></div>
      <div><h2>AI 应用</h2><p>在 <a href="/projects/rag/">Model Lab</a> 里训练检索模型，复盘难负例如何改变文档排名。沿着 Agent 的工具记录，把回答里的关键信息追溯到原文。</p></div>
      <div><h2>C++ 系统开发</h2><p>在 <a href="/projects/fighting/">Fighting Netcode</a> 里实现权威对战服务器，用回环压测和弱网回放核对调度与预测。用 Drogon 和 libevent 写网络服务，处理连接分发、线程协作和慢客户端积压。</p></div>
      <div><h2>实现与验证</h2><p>笔记从具体问题出发，记录可运行的实现、测试条件和排查过程。项目页链接到代码与验证记录，文章按专题整理，方便沿着问题继续查阅。</p></div>
    </div>

    <div class="portfolio-actions">
      <a class="portfolio-button primary" href="/projects/">查看项目</a>
      <a class="portfolio-button" href="/articles/">技术文章</a>
      <a class="portfolio-button" href="https://github.com/ChutianDuan">GitHub</a>
      <a class="portfolio-button" href="mailto:3383006954@qq.com">邮件联系</a>
    </div>
  </section>
</section>
{% endraw %}
