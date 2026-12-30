---
title: "OpenCV 亚像素测量：从灰度剖面到边缘细化"
date: 2026-10-03 17:03:25
updated: 2026-12-30 08:12:53
categories:
  - "学习"
  - "OpenCV 与工业视觉"
permalink: /notes/liunx-c-工程化/15-opencv亚像素测量/
series: "OpenCV 与工业视觉"
series_order: 7
---

轮廓给出 199 px，JSON 的细化值却接近 200 px。多出来的小数不是凭空提高分辨率，而是借助灰度过渡估计连续边缘的位置。估计成立需要正确的粗边缘、采样方向和可辨识的亮度峰。

本文对应 ScrewMetrology `6782dfd` 的 `src/metrology.cpp`，项目实验使用 C++17 / OpenCV 5.0.0。[返回系列导读](/notes/liunx-c-工程化/12-opencv实战导读/)。

## 1. 粗轮廓与灰度边缘承担不同职责

二值轮廓定位候选边界，原始灰度用于细化。沿粗边缘的单位法线 n 采样：

```text
P(k) = P₀ + k·n
I(k) = gray(P(k))
g(k) = |I(k+1) − I(k−1)| / 2
```

总长两端沿主轴采样，截面两侧沿横向轴采样。方向偏离法线时测到的过渡会变宽，也可能把螺纹、阴影或反光当作端面。

`P(k)` 通常不是整数坐标，需要双线性插值。设整数格点是 `(x,y)`，小数偏移为 dx、dy，则：

```text
I = (1−dy)[(1−dx)I(x,y) + dx·I(x+1,y)]
  + dy[(1−dx)I(x,y+1) + dx·I(x+1,y+1)]
```

四个邻点都必须有效。越界不能继续读取，更不能用 0 填补后假装边缘可靠。项目搜索半径外额外采样一点，为中心差分保留邻点。

## 2. 用三点抛物线估计梯度峰

在离散梯度的最大值附近，设左、中、右三个值为 g₋、g₀、g₊。局部抛物线顶点相对整数峰的小数偏移为：

```text
δ = 0.5 · (g₋ − g₊) / (g₋ − 2g₀ + g₊)
```

分母对应局部曲率。峰应向下弯曲；曲率接近零表示不稳定，峰位于搜索端点则缺少邻点。项目还拒绝弱峰、较远的近等强多峰，以及绝对偏移过大的拟合。

### 2.1 可独立运行的峰拟合示例

这个小程序仅检查三点公式和关键拒绝路径，**不是完整图像边缘检测器**。保存为 `peak_fit.cpp`，用 C++17 编译运行。

```cpp
#include <cmath>
#include <iostream>
#include <optional>
#include <stdexcept>

std::optional<double> offset(double left, double mid, double right) {
    if (!std::isfinite(left) || !std::isfinite(mid) || !std::isfinite(right)
        || mid < 5.0 || mid < left || mid < right) return std::nullopt;
    const double curvature = left - 2*mid + right;
    if (curvature >= -1e-6) return std::nullopt;
    const double delta = 0.5*(left-right)/curvature;
    if (std::abs(delta) > 0.75) return std::nullopt;
    return delta;
}
int main() {
    // g(x)=20−4(x−0.25)^2 在 x=−1,0,1 的采样。
    const auto fitted = offset(13.75, 19.75, 17.75);
    if (!fitted || std::abs(*fitted-0.25) > 1e-12)
        throw std::runtime_error("peak recovery failed");
    if (offset(10,10,10) || offset(0.2,0.3,0.2))
        throw std::runtime_error("invalid peak accepted");
    std::cout << "peak offset: " << *fitted << " px\n";
}
```

```sh
c++ -std=c++17 -Wall -Wextra -pedantic peak_fit.cpp -o peak_fit
./peak_fit
```

真实测量还需要方向正确、采样有效、没有多峰，并保证两侧结果对应同一尺寸。

## 3. 两侧偏移怎样变成尺寸修正

项目让两侧都沿同一正轴采样。因此修正距离为：

```text
D_refined = D_pixel + offset_high − offset_low
```

起点向正方向移动会缩短距离，终点向正方向移动会增长距离，不能把两个偏移直接相加。返回值是相对粗边缘的有符号偏移，也不是最终图像坐标。

整体总长、最大投影宽度和杆宽各有自己的定义。项目不把“旋转 ROI 中最宽的一列”偷偷替换成“轮廓投影范围”。头部长度来自宽度剖面阈值分界，不是灰度边缘，所以不标称亚像素头长。

## 4. 为什么要允许降级

| 失败条件 | 含义 | 应对方式 |
| --- | --- | --- |
| 采样越界 | 缺少合法邻域 | 保留粗测量并记录失败 |
| 平坦或弱梯度 | 边缘信息不足 | 检查照明、对比度和模糊 |
| 多个近等强峰 | 无法唯一对应目标边缘 | 检查螺纹、反光或邻近目标 |
| 整体有效截面不足 | 大部分轮廓不支持细化 | 不输出伪精确的整体结果 |

项目整体细化要求长度两端有效，并且至少 60% 的尝试截面成功。整体长宽失败时保留像素值；头宽和杆宽还可能单独没有有效细化结果。读取 `preferred_px` 时应理解它是逐项优选，不是“全字段都来自亚像素”。

降级与几何不可靠也不同：前者说灰度细化未成功，后者说工件本身的完整性或方向不足以可靠判定。不能通过关闭质量检查把失败变成 OK。

## 5. 同图比较像素和亚像素

完成导读的构建与合成图生成后运行：

```sh
build/screw_metrology measure --input data/synthetic/images/rotation_0.png \
  --config config/synthetic.yaml --no-subpixel --output result/learn/pixel
build/screw_metrology measure --input data/synthetic/images/rotation_0.png \
  --config config/synthetic.yaml --output result/learn/subpixel
```

比较 `pixel`、`subpixel`、`preferred_px` 与 `subpixel_status`，再与 200、40、20 px 的名义总长、头宽、杆宽比较。不要只统计小数位数。

仓库 2026-10-03 的 39 张合成图报告中，杆宽 MAE 从 0.9359 px 降至 0.1030 px，总长 MAE 从 0.2645 px 降至 0.2476 px。收益取决于形状、噪声及尺寸定义，不能推广为所有图像上的固定精度提升。独立解析边缘测试也需要结合其真值和误差阈值解释。

## 6. 什么时候应先修复分割

如果粗轮廓落在木纹上，亚像素只会更精细地估计木纹；如果尖端被截断，细化无法补出隐藏的长度；如果尺度错误，精细像素仍会换算成错误毫米。

先证明“测的是正确工件和正确边缘”，再讨论细化收益。这也是[尺度、公差与误差评估](/notes/liunx-c-工程化/16-opencv尺度公差与误差评估/)的前提。

> 以下工业扩展使用单独的[配套示例](/notes/liunx-c-工程化/opencv工业视觉示例/)，与前文的项目测试分开验证。

## 7. 工业扩展：一维测量卡尺怎样形成

以下卡尺方法与配套程序是独立扩展。卡尺不是一个特殊的放大工具，而是在预期边缘附近布置受约束的灰度搜索。

```text
粗定位 → 确定法线及搜索范围 → 沿法线采样
→ 可沿切向窄带平均 → 计算有符号梯度
→ 极性/幅度/多峰检查 → 峰位置细化 → 回到图像坐标
```

若灰度由暗到亮，沿采样正方向的梯度为正；反向采样时极性也反转。先取绝对值会丢掉这个约束，容易在外边缘与反光内边缘之间跳动。

切向平均可以降低部分噪声，但必须保持这一窄带内边缘近似平直；倾斜、曲率大或跨越头杆分界时，平均会把多个不同位置混成宽峰。法线方向与宽度应由工件几何限定，而非全图固定。

### 7.1 采样步长与搜索半径是两个参数

采样步长决定对灰度插值后的曲线观察得多密；更小步长不等于新增光学信息。搜索半径应覆盖粗定位误差，又不要宽到包含相邻螺纹、双层边或另一工件。峰落在窗口端部应判为范围不足，不能硬做三点拟合。

## 8. 工业扩展：多扫描线聚合要保留几何含义

测杆宽时，可在稳定杆段布置多组平行截面，每组分别测左右边缘，先得到配对宽度，再聚合。若截面定义不一致，先聚合左边、再聚合右边可能拼出一条从未实际测过的尺寸。

中位数能抵抗少量离群截面；也可用 MAD 观察离散性：

```text
median = 中位数(di)
MAD = 中位数(|di − median|)
```

当真实零件有锥度、螺纹或弯曲时，宽度变化可能就是待测信息，不能一律当离群点删除。配方应明确测平均直径、最小宽度、最大宽度还是指定轴向位置的宽度。

圆或直线的多边缘点可进入稳健几何拟合，见[几何拟合](/notes/liunx-c-工程化/22-opencv边缘与几何拟合/)。记录有效截面比例、拒绝原因与空间分布，避免仅剩一小段成功却被解释为整件可测。

## 9. 工业扩展：模糊、噪声与“精确但不准确”

理想对称台阶经过对称平滑，边缘中点未必偏移；但梯度变小后，噪声对位置的影响通常变大。相邻双边缘、非对称反光、饱和和运动拖影还会改变峰的位置或形状。

亚像素方法输出 20.3125 px，并不证明误差小于 0.01 px。应使用独立解析边缘或真实标准件比较有符号偏差、RMSE、最大误差和失败率；失败样本必须留在分母说明里。

```sh
./build/caliper
```

[caliper.cpp](/assets/screw-metrology/examples/caliper.cpp) 用误差函数生成位置 20.3 px 的连续边缘，比较 σ=0.8、1.2、2.5 的模糊，在固定噪声下输出 100 次位置 RMSE。另用 21 条扫描线中的一个错位扫描，演示中位数抗单个离群值。

程序要求中位位置误差小于 0.05 px、这些合成噪声样本最大误差小于 0.3 px；低对比度、错误极性、饱和、短剖面和近等强多峰必须拒绝。输入直接是合成一维剖面，因此未覆盖真实图像双线性采样与方向估计误差；这些前提仍需独立验证。

| 问题 | 更应检查的证据 | 调整 |
| --- | --- | --- |
| 位置在两条边之间跳动 | 梯度有无多个强峰 | 极性、窗口、成像 |
| 小数位稳定但尺寸偏大 | 基准、边缘定义和尺度 | 用标准件查系统偏差 |
| 平均后更模糊 | 窄带是否跨曲线/倾斜边 | 缩窄平均带或重估方向 |
| 长度准，杆宽不准 | 不同尺寸的边缘定义 | 分项验证，避免统一宣称精度 |

## 10. 参考资料

- [对应测量和边缘细化源码](https://github.com/ChutianDuan/ScrewMetrology/blob/6782dfd337169fb6c77dc7378b9eafd44ff530ce/src/metrology.cpp)。
- [解析边缘与失败路径测试](https://github.com/ChutianDuan/ScrewMetrology/blob/6782dfd337169fb6c77dc7378b9eafd44ff530ce/tests/test_core.cpp)。
- [合成尺寸验证记录](https://github.com/ChutianDuan/ScrewMetrology/blob/6782dfd337169fb6c77dc7378b9eafd44ff530ce/docs/validation.md)。
