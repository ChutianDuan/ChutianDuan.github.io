---
title: "OpenCV 工业视觉示例与验证记录"
date: 2026-10-20 10:58:32
updated: 2026-10-20 10:58:32
source_updated: 2026-12-30 08:12:53
categories:
  - "学习"
  - "OpenCV 与工业视觉"
permalink: /notes/liunx-c-工程化/opencv工业视觉示例/
series: "OpenCV 与工业视觉"
series_order: 14
---

这组实验配合 [OpenCV 实战导读](/notes/liunx-c-工程化/12-opencv实战导读/) 使用。十个 C++17 程序自行生成图像、点集或灰度剖面，可以在没有相机、机器人和训练数据的情况下复现实验。相机标定示例用已知参数检验恢复误差，手眼标定示例分别检验眼在手上和眼在手外两种安装方式。

每个程序单独验证一个视觉问题。ScrewMetrology 的项目指标仍以原仓库的测试记录为准。

## 1. 构建与运行

需要 CMake ≥3.16、C++17 编译器和 OpenCV 开发库。运行不需要 highgui 或桌面窗口；PNG 编解码能力用于采集模拟与记录回放。

先把 [CMakeLists.txt](/assets/screw-metrology/examples/CMakeLists.txt)、[common.hpp](/assets/screw-metrology/examples/common.hpp) 和下表中的十个 `.cpp` 文件保存到同一个空目录。CMake 会同时配置全部十个目标，构建单个程序时也要备齐这些文件。

进入该目录后执行以下命令。

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build -j 4
ctest --test-dir build --output-on-failure
```

若 CMake 找不到 OpenCV，在配置时追加 `-DOpenCV_DIR=/path/to/opencv`，将示例路径替换为包含 `OpenCVConfig.cmake` 的目录。构建结果放在 `build` 中。

各版本需要的模块见下表。

| 版本 | 必需模块 |
| --- | --- |
| OpenCV 4 | core、imgproc、imgcodecs、features2d、calib3d |
| OpenCV 5 | core、imgproc、imgcodecs、features、geometry、calib |

配套 `common.hpp` 按主版本选择头文件。API 知识说明参考 [OpenCV 4.13 文档](https://docs.opencv.org/4.13.0/index.html)；**实际只在下述 OpenCV 5 环境编译运行**，不声称已完成 4.x、Linux 或 Windows 的构建验证。已安装库的模块和行为，以 `CV_VERSION`、`getBuildInformation()` 和实际测试为准。

## 2. 每个程序验证什么

| 程序 | 输入与主要行为 | 通过条件及关键拒绝路径 |
| --- | --- | --- |
| [imaging_segmentation](/assets/screw-metrology/examples/imaging_segmentation.cpp) | 矩形亮度/噪声/模糊/平场；接触双圆分水岭 | 原图 IoU=1；亮度漂移 IoU<0.01；饱和动态范围为0；平场 IoU>0.999；一个连通域得到两个有效区域；空图/16位错误输入拒绝 |
| [mat_memory](/assets/screw-metrology/examples/mat_memory.cpp) | 非连续 ROI、共享图、模拟带 stride 的 SDK 缓冲 | ROI 和为84；共享图看到覆盖；深拷贝及交接快照保留原值 |
| [matching](/assets/screw-metrology/examples/matching.cpp) | 双模板、ORB 平面透视定位 | 两实例位置准确；最大角点误差<3px；空白无匹配、常量模板拒绝 |
| [geometry_fit](/assets/screw-metrology/examples/geometry_fit.cpp) | 有噪点/离群点的直线与圆、干净椭圆 | 稳健斜率误差<0.01；圆心/半径误差<0.1px；椭圆等效半径误差<0.1px；共线圆样本拒绝 |
| [caliper](/assets/screw-metrology/examples/caliper.cpp) | 解析灰度剖面、噪声、模糊、多扫描线 | 中位位置误差<0.05px；所测噪声样本最大误差<0.3px；弱峰、错误极性、饱和、多峰、短剖面拒绝 |
| [plane_mapping](/assets/screw-metrology/examples/plane_mapping.cpp) | 畸变投影、去畸变、倾斜平面映射 | 独立60mm段误差<0.001mm；沿板+Z偏离20mm后错误映射偏差>1mm；共线对应拒绝 |
| [defects](/assets/screw-metrology/examples/defects.cpp) | 整数平移和亮度偏移下的缺料/毛刺/暗线 | 良品0异常、缺陷3区域且覆盖真值点；位移误差<0.5px；弱对比参考拒绝 |
| [pipeline](/assets/screw-metrology/examples/pipeline.cpp) | 离线PNG模拟采集、快照、有界队列、记录/回放 | FIFO、满队列拒绝、关闭排空、版本不符、过期、OK/NG；三帧记录回放一致 |
| [camera_calibration](/assets/screw-metrology/examples/camera_calibration.cpp) | 15组无人工观测噪声的角点投影 | 校验RMS<0.001px、K相对误差<0.001；重复正视姿态拒绝 |
| [handeye_calibration](/assets/screw-metrology/examples/handeye_calibration.cpp) | 已知变换的12组位姿 | 旋转矩阵差、平移差、闭环与AX−XB数值残差各<1e-7；同轴退化拒绝；另验证眼在手外 |

固定随机种子用于可复现。门限针对这些合成数据及量纲定义，不能直接作为生产配方。程序中 `require` 会在 Release 构建中继续执行，不依赖可能被 NDEBUG 关闭的 assert。

几何拟合直接接收点集，卡尺直接接收一维剖面，二者不包含真实相机边缘提取全链路。缺陷例只生成整数平移与加性亮度变化；未验证任意姿态、局部反光或通用缺陷分类。

## 3. 单独实验与回放

```sh
./build/imaging_segmentation
./build/mat_memory
./build/matching
./build/geometry_fit
./build/caliper
./build/plane_mapping
./build/defects
./build/pipeline
./build/camera_calibration
./build/handeye_calibration
./build/handeye_calibration --eye-to-hand
```

以下两条是预期失败实验，退出码应为 1；CTest 已通过 WILL_FAIL 将这两个非零退出作为通过：

```sh
./build/camera_calibration --degenerate
./build/handeye_calibration --degenerate
```

原始像素与最小元数据记录/回放：

```sh
./build/pipeline --record ./replay-demo
./build/pipeline --replay ./replay-demo
```

`--record` 要求新目录，写入3张PNG和3份YAML，分别对应 OK、NG、NOT_EVALUATED:stale。元数据记录帧号、文件名、配方、标定、逻辑帧龄与预期状态。回放使用历史逻辑帧龄；不使用进程间不可移植的 steady_clock 原始计数。

`./build/pipeline --roundtrip` 会在独立临时目录中生成并回放，成功后清理自身目录；异常时保留产物供排查。它没有测试相机实时采集或 PLC 通信。默认运行中仅两个耗时样本的 P95/P99 是接口演示，不是性能验收。

## 4. 2026-10-20 实际验证记录

环境：macOS arm64、AppleClang 21.0.0、C++17、OpenCV 5.0.0、Debug；CMake 配置、十个程序编译及 **14/14 项 CTest 均通过**。开启 `-Wall -Wextra -Wpedantic`，最终构建无编译警告。局部坐标与亚像素章节的两个独立标准库程序也已提取编译运行，局部坐标往返误差为 0 px，三点峰拟合偏移为 0.25 px。

| 观察项 | 本次结果 | 解释 |
| --- | --- | --- |
| 分割 IoU | 干净1、漂移0、噪声0.998542、模糊0.93375 | 固定阈值对亮度漂移失败，其他数值只描述本例 |
| 平场/分水岭 | 校正IoU=1、2个区域 | 简化成像模型与相近尺寸双圆 |
| ORB 最大角点误差 | 约0.413px | 纹理平面已知变换，不是毫米精度 |
| 稳健几何 | 斜率约0.200208；圆心误差约0.00403px | 输入是合成点集 |
| 卡尺 RMSE | σ=0.8/1.2/2.5时约0.0401/0.0270/0.0741px | 离散拟合偏差与噪声同时参与，不应期待单调关系 |
| 平面长度 | 60mm；偏离平面后约57.9018mm | +Z沿本例板法线朝远离相机方向 |
| 差分缺陷 | 位移(3,−2)、良品0、异常3区域 | 对齐、补偿与真值位置检查 |
| 相机标定 | 校验RMS约1.14e-5px、K相对误差约1.80e-7 | 无人工角点噪声的合成恢复 |
| 手眼标定 | 两种安装方式及闭环均通过 | 退化分支按预期拒绝 |
| 回放 | OK、NG、过期未判定依次复现 | 模拟亮度配方及逻辑时间 |

真实硬件的精度、GR&R、端到端节拍、断连恢复、长时间稳定性、生产存档和输出确认均未实测。示例中的 NG/OK 不替代原项目公差配方，也不说明接入任何外部设备。
