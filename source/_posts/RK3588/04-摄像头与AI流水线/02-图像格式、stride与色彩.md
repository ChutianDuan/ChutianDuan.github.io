---
title: "图像格式、stride 与色彩"
date: 2026-10-23 15:55:37
updated: 2026-10-23 15:55:37
categories:
  - "学习"
  - "RK3588"
  - "04-摄像头与AI流水线"
permalink: /notes/rk3588/04-摄像头与ai流水线/02-图像格式-stride与色彩/
series: "RK3588"
series_order: 16
---

区分像素的逻辑组织、实际内存布局和颜色解释。通用格式示例保留前置条件，RK3588 RGA 对齐约束单独说明。

## 图像格式、stride 与平面布局

### 先区分布局、颜色和压缩

| 格式 | 内存组织 | 紧密排列的理论大小 | 主要注意事项 |
| --- | --- | --- | --- |
| RGB24 / BGR24 | 每像素 3 字节 | `W × H × 3` | 通道顺序不同 |
| YUYV | 打包的 YUV 4:2:2 | `W × H × 2` | 两个水平相邻像素共享 U、V |
| NV12 / NV21 | 半平面 YUV 4:2:0 | `W × H × 3 / 2` | 分别为 UV / VU 顺序，通常要求偶数宽高 |
| MJPEG | JPEG 压缩数据 | 随内容和压缩参数变化 | 需要解码，使用当前帧的有效长度 |
| Bayer RAW | 每像素记录一个颜色采样 | 取决于位宽和打包形式 | 不是现成 RGB；需明确 Bayer 排列及 ISP 处理 |

这些公式用于估算，不代替驱动返回的分配大小。以下 YUV 示例讨论常见 8 位、线性布局，不涵盖所有平铺、压缩或高位深格式。

### YUYV：两个像素占四个字节

```text
字节：  Y0  U0  Y1  V0
像素0：Y0 + U0 + V0
像素1：Y1 + U0 + V0
```

YUYV 与 UYVY 的字节顺序不同，不能只看到“YUV422”就使用同一个转换常量。

参考：[Packed YUV 格式](https://docs.kernel.org/userspace-api/media/v4l/pixfmt-packed-yuv.html)。

### NV12：亮度区与交错色度区

宽 4、高 2、无 padding 的小图如下：

| 偏移 | 区域 | 四个连续字节 |
| --- | --- | --- |
| 0 | 第 0 行 Y | `Y00 Y01 Y02 Y03` |
| 4 | 第 1 行 Y | `Y10 Y11 Y12 Y13` |
| 8 | UV | `U0 V0 U1 V1` |

8 个像素有 8 个亮度字节；每个 2×2 区域共享一组 U、V，总共 12 字节。NV21 则把每组 UV 交换为 VU。

标准连续 NV12 的 Y、UV 区在同一内存平面中。NV12M 用两个可独立描述的内存平面；不能仅凭名字中有两个颜色区域，就认为一定需要两个独立缓冲区。

参考：[Planar / semi-planar YUV 格式](https://docs.kernel.org/userspace-api/media/v4l/pixfmt-yuv-planar.html)。

### stride、容量和有效载荷不能互换

| 字段 | 描述什么 | 用在哪里 |
| --- | --- | --- |
| `width` / `height` | 可见图像宽高 | 图像尺寸、坐标范围 |
| `bytesperline` | 相邻行起始地址的字节距离 | 行寻址、转换参数 |
| `sizeimage` | 协商格式需要的图像缓冲大小 | 分配需求，压缩格式常涉及最大容量需求 |
| `QUERYBUF` 的长度 | 实际缓冲区容量 | `mmap` 长度和边界校验 |
| `bytesused` | 本次缓冲区已使用的字节范围 | 保存、解码和有效性检查 |
| `data_offset` | 多平面描述中的数据起点 | 按平面定位实际图像数据 |

例如宽 4 的 YUYV 每行有效数据是 8 字节，但驱动可能返回 16 字节 stride。第 1 行从偏移 16 开始，不是从偏移 8 开始。

```cpp
// 已确认 data、stride 和行号有效。
uint8_t* row = data + size_t(y) * stride;
```

压缩帧可能只使用大缓冲区的一部分。容量为 1 MiB、当前 MJPEG 为 120000 字节时，应把 120000 字节送给解码器，而不是整块容量。

参考：[单平面格式结构](https://docs.kernel.org/userspace-api/media/v4l/pixfmt-v4l2.html)、[多平面格式结构](https://docs.kernel.org/userspace-api/media/v4l/pixfmt-v4l2-mplane.html)。

### 单平面 API 与多平面 API

| 对比项 | 单平面 API | 多平面 API |
| --- | --- | --- |
| 类型 | `VIDEO_CAPTURE` | `VIDEO_CAPTURE_MPLANE` |
| 格式结构 | `fmt.fmt.pix` | `fmt.fmt.pix_mp` |
| 内存平面信息 | 一个缓冲区描述 | `v4l2_plane` 数组 |
| `v4l2_buffer.length` | 缓冲容量，单位字节 | 传入的 plane 数组容量；返回已填写的平面数 |
| 每平面容量和占用 | `buf.length`、`buf.bytesused` | `planes[p].length`、`bytesused`、`data_offset` |
| MMAP 偏移 | `buf.m.offset` | `planes[p].m.mem_offset` |

多平面 API 也能承载只有一个内存平面的格式。内存平面数既不等于 RGB 通道数，也不一定等于 YUV 分量区数量；读取协商结果中的 `num_planes`。

多平面出队后，通常按以下关系检查每个平面：

```text
0 <= data_offset <= bytesused <= length
有效数据起点 = 对应映射地址 + data_offset
有效数据长度 = bytesused - data_offset
```

同时核对 `length` 没有超出记录的映射容量。`QUERYBUF/QBUF/DQBUF` 都要准备有效的 `m.planes` 数组，不能把它留作空指针；每次重新初始化结构时都要重新设置。

参考：[单平面与多平面 API](https://docs.kernel.org/userspace-api/media/v4l/planar-apis.html)、[缓冲区字段](https://docs.kernel.org/userspace-api/media/v4l/buffer.html)。

### RAW 和色彩元数据

RAW10 并不总是每像素恰好占 10 个连续 bit。例如部分 RAW10 格式在内存中以 16 位容器存放，另一些格式才采用打包形式。必须核对 FourCC、Bayer 排列、字节序和 stride，不能统一用 `W × H × 10 / 8` 分配。

同为 NV12，也可能有不同的 Y′CbCr 编码矩阵、量化范围和传递函数。应记录 `colorspace`、`ycbcr_enc`、`quantization`、`xfer_func`，避免 BT.601/BT.709 或 limited/full range 不匹配造成颜色、明暗异常。

参考：[16 位容器 RAW10](https://docs.kernel.org/userspace-api/media/v4l/pixfmt-srggb10.html)、[打包 RAW10](https://docs.kernel.org/userspace-api/media/v4l/pixfmt-srggb10p.html)、[V4L2 色彩定义](https://docs.kernel.org/userspace-api/media/v4l/colorspaces-defs.html)。

### 用 OpenCV 建立可对照的图像结果

以下是同步转换片段，假设帧已成功出队，数据长度已经校验，尺寸、stride 和布局来自实际协商结果。

```cpp
// YUYV，p 指向有效像素起点。
cv::Mat yuyv(height, width, CV_8UC2, p, stride);
cv::Mat bgr;
cv::cvtColor(yuyv, bgr, cv::COLOR_YUV2BGR_YUYV);
```

```cpp
// 只适用于已确认 UV 紧跟可见 Y 行、无额外高度填充的线性 NV12。
uint8_t* uv_ptr = p + size_t(stride) * height;
cv::Mat y(height, width, CV_8UC1, p, stride);
cv::Mat uv(height / 2, width / 2, CV_8UC2, uv_ptr, stride);
cv::Mat bgr;
cv::cvtColorTwoPlane(y, uv, bgr, cv::COLOR_YUV2BGR_NV12);
```

NV12M 应分别使用两平面的有效地址和实际步长；未知的 tiled、压缩或 BSP 特殊布局不能直接套上述指针公式。OpenCV 转换常量也不会自动读取 V4L2 色彩元数据，需确认解释方式相容。

```cpp
// MJPEG：payload_size 已经完成边界及 int 范围检查。
cv::Mat encoded(1, static_cast<int>(payload_size), CV_8UC1, p);
cv::Mat bgr = cv::imdecode(encoded, cv::IMREAD_COLOR);
if (bgr.empty()) {
    // 记录解码失败，按帧错误策略处理。
}
```

外部指针构造的输入 `cv::Mat` 只是视图；复制 Mat 对象也不会自动复制像素。`cvtColor`、`imdecode` 的输出通常需要另一块图像内存。同步操作用完源图后才能归还采集缓冲；若要异步保留原图，应延长使用权或显式复制。

参考：[OpenCV 颜色转换](https://docs.opencv.org/4.x/d8/d01/group__imgproc__color__conversions.html)、[内存解码](https://docs.opencv.org/4.x/d4/da8/group__imgcodecs.html)、[Mat 外部内存语义](https://docs.opencv.org/4.x/d3/d63/classcv_1_1Mat.html)。

## Stride 的单位必须分别核对

| 层次 | 典型字段 | 含义 |
| --- | --- | --- |
| V4L2 | `bytesperline` | 相邻图像行的字节跨度 |
| IM2D | `wstride` | 图像虚宽，单位是像素 |
| IM2D | `hstride` | 图像虚高，单位是行 |
| RKNN | `w_stride`、`size_with_stride` | 张量宽方向 stride、包含对齐的容量；按布局和版本解释 |

例如 RGB888 的有效宽度为 638 像素，分配虚宽为 640 像素，则行跨度为 `640×3=1920` 字节。
对应 IM2D `width=638`、`wstride=640`；不能传 `wstride=1920`。
只有确认为线性 RGB888 且字节跨度能被 3 整除时，才能用 `bytesperline / 3` 得到像素虚宽。
对 8-bit 线性 NV12 的 Y 平面，字节 stride 数值通常与像素虚宽相同，但这不代表两者单位相同。

官方 RGA3 对齐表中，线性 RGB888/BGR888 和常见 8-bit NV12 的 `wstride` 要求 16 像素对齐；YUV 还有坐标、宽高及虚高等限制。
RGA2、压缩布局、10-bit 格式的规则不同，不要统一使用“所有格式 16 对齐”。
参考：[RGA 开发指南中的格式对齐表](https://github.com/airockchip/librga/blob/main/docs/Rockchip_Developer_Guide_RGA_CN.md)。

紧密排列时，1920×1080 NV12 是 `1920×1080×3/2=3,110,400` 字节，640×640 RGB888 是 `640×640×3=1,228,800` 字节。
这些数值只用于估算，不能代替实际分配长度。
若 NV12 使用更大的虚高，其 UV 起点可能位于 Y 的存储高度之后；错误地用有效高度计算 UV 起点会读错颜色。
导入容量应覆盖实际访问范围，不应使用本帧 `bytesused` 代替缓冲区完整容量。

## 可本机运行：padding、NV12 布局与 RGB/BGR 色块

**代码块标识：`pixel-layout-python`。** 这是仅依赖 Python 3 标准库的完整程序，可在开发电脑运行，无需摄像头或 RK3588。它验证地址计算，再生成 RGB 色条图与“把 BGR 当 RGB”的对照图。代码只说明内存布局，不代替硬件格式约束或精确色彩变换。

```python
from pathlib import Path

# 示例自定义线性 NV12 存储：有效 4x2，stride=8，Y 存储高=4。
# UV 起点由这个示例的布局契约决定；不是所有 V4L2 NV12 的通用推断。
w, h, stride, storage_h = 4, 2, 8, 4
uv_offset = stride * storage_h
buf = bytearray([0xEE] * (stride * storage_h * 3 // 2))
for y in range(h):
    buf[y * stride:y * stride + w] = bytes([16, 64, 128, 235])
for y in range(h // 2):
    buf[uv_offset + y * stride:uv_offset + y * stride + w] = bytes([128] * w)
assert uv_offset == 32
assert len(buf) == 48
assert list(buf[0:w]) == [16, 64, 128, 235]
assert list(buf[stride:stride + w]) == [16, 64, 128, 235]
assert list(buf[uv_offset:uv_offset + w]) == [128] * w
assert buf[w:stride] == bytes([0xEE] * (stride - w))
print(f"NV12: payload 12 bytes; allocation {len(buf)} bytes; UV offset {uv_offset}")

# RGB888 可见6x2，行跨度24字节；每行有效18字节，其余为padding。
rgb_w, rgb_h, rgb_stride = 6, 2, 24
colors = [(255, 0, 0), (0, 255, 0), (0, 0, 255)]
rgb = bytearray([0xEE] * (rgb_stride * rgb_h))
for y in range(rgb_h):
    for x in range(rgb_w):
        offset = y * rgb_stride + x * 3
        rgb[offset:offset + 3] = bytes(colors[x // 2])

def write_ppm(path, bgr_as_rgb=False):
    with Path(path).open("wb") as out:
        out.write(f"P6\n{rgb_w} {rgb_h}\n255\n".encode("ascii"))
        for y in range(rgb_h):
            row = rgb[y * rgb_stride:y * rgb_stride + rgb_w * 3]
            if bgr_as_rgb:
                row = b"".join(row[x:x + 3][::-1] for x in range(0, len(row), 3))
            out.write(row)

write_ppm("rgb-bars.ppm")
write_ppm("bgr-as-rgb.ppm", bgr_as_rgb=True)
header = b"P6\n6 2\n255\n"
assert Path("rgb-bars.ppm").read_bytes() == header + bytes(
    [255, 0, 0] * 2 + [0, 255, 0] * 2 + [0, 0, 255] * 2
) * rgb_h
assert Path("rgb-bars.ppm").read_bytes() != Path("bgr-as-rgb.ppm").read_bytes()
print("RGB/BGR and row padding checks passed")
```

将代码保存到临时目录后执行：

```bash
python3 pixel_layout.py
```

预期第一张图从左到右为红、绿、蓝，第二张为蓝、绿、红；PPM 文件没有把每行的 6 字节 padding 当作像素写入。尺寸较小，查看时可以放大。NV12 示意中错误使用 `stride × 可见高度 = 16` 定位 UV，会落到 Y 的高度 padding；正确起点 32 来自已知存储高度，不是仅凭可见高推导。

## 从测试图到板端验证

先使用已知色块和棋盘图，分别验证 RGB/BGR、NV12/NV21、stride、ROI 和 padding。保存原始数据时同时记录像素格式、有效尺寸、存储高度、每平面容量/偏移、色彩元数据；只给 `.raw` 文件改后缀无法补齐这些信息。

几何与内存布局正确后，再检查 YUV 矩阵和 full/limited range。RGA 与 OpenCV 可能使用不同插值、舍入或色彩默认值，不能要求所有变换逐字节相同；应比较错位、通道顺序、亮度范围和可接受误差，并保留同一固定输入作基线。

## 自测

- NV12 的两个颜色区域为什么不一定对应两个 FD？
- bytesperline、sizeimage、映射长度和 bytesused 各表示什么？
- RGB888 的1920字节行跨度应怎样转换成IM2D像素虚宽？
- 有高度padding时为什么不能用可见高度定位UV？
- 颜色变绿、红蓝互换、亮度异常应分别先检查什么？

## 官方参考

- [V4L2 pixel formats](https://docs.kernel.org/userspace-api/media/v4l/pixfmt.html)
- [V4L2 multi-planar API](https://docs.kernel.org/userspace-api/media/v4l/planar-apis.html)
- [V4L2 buffer fields](https://docs.kernel.org/userspace-api/media/v4l/buffer.html)
- [V4L2 colorspaces](https://docs.kernel.org/userspace-api/media/v4l/colorspaces-defs.html)
- [OpenCV color conversions](https://docs.opencv.org/4.x/d8/d01/group__imgproc__color__conversions.html)
- [Rockchip RGA 开发指南：格式与对齐](https://github.com/airockchip/librga/blob/main/docs/Rockchip_Developer_Guide_RGA_CN.md)

[返回 RK3588 学习导航](/notes/rk3588/)
