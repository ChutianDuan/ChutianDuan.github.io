---
title: "Linux 工程工具链六周学习计划"
date: 2026-12-30 08:12:53
updated: 2026-12-30 08:12:53
categories:
  - "学习"
  - "Linux 与 C++ 工程化"
permalink: /notes/linux与c-工程化/00-linux工程工具链六周学习计划/
series: "Linux 与 C++ 工程化"
series_order: 0
---

选一个能独立编译的 C++ 小项目，用六周走完从构建到部署的过程。每周保留一条可复跑的命令、一份输出和一个遇到的问题，最后用同一组输入比较部署前后的延迟。

## 第一周　编译与链接

工具与概念　GCC、ELF、objdump、readelf、nm

参考资料　《程序员的自我修养》

练习　[01 编译模型与链接](/notes/现代c-实践/16-编译模型-链接与cmake入门/)

## 第二周　工程构建与测试

工具与概念　CMake、Ninja、CTest、GoogleTest

参考资料　Mastering CMake

练习　[02 CMake](/notes/liunx-c-工程化/1-cmake学习笔记/) → [03 依赖管理](/notes/现代c-实践/22-依赖管理与包管理-fetchcontent-vcpkg-conan/) → [04 GoogleTest 与 CTest](/notes/liunx-c-工程化/2-googletest-ctest-工程实践/)

## 第三周　程序调试

工具与概念　GDB、AArch64、栈帧、Core Dump

参考资料　ARM64 Linux Debugging

练习　[05 调试与 Sanitizer](/notes/现代c-实践/17-测试-调试与sanitizer工具链/)，结合[构造失败实验](/notes/现代c-实践/04-从new到内存页的分配与释放/)跟踪析构顺序

## 第四周　程序正确性

工具与概念　ASan、TSan、死锁、内存泄漏

参考资料　KDAB、Sanitizer 文档

练习　[06 Sanitizer 与 Fuzz](/notes/liunx-c-工程化/sanitizer-fuzz-实战/)，用[任务交接实验](/notes/现代c-实践/20-多线程任务交接与多态对象的生命周期/)检查错误路径和退出顺序

## 第五周　系统性能分析

工具与概念　top、pidstat、vmstat、strace、perf

参考资料　《性能之巅》

练习　[07 Linux 系统原理](/notes/liunx-c-工程化/4-系统原理/) → [08 性能排查](/notes/liunx-c-工程化/3-liunx性能优化笔记/) → [09 perf 与火焰图](/notes/liunx-c-工程化/6-系统监控/)

## 第六周　综合工程实战

工具与概念　perf、ftrace、性能回归测试

参考资料　Brendan Gregg 博客

练习　[10 日志](/notes/liunx-c-工程化/日志系统/) → [11 Docker 部署](/notes/liunx-c-工程化/10-docket/)，与[基准测试](/notes/高性能c-并行编程/16-benchmark与性能分析方法/)对比部署前后的延迟
