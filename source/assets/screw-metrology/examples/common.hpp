#pragma once
#include <opencv2/core.hpp>
#include <opencv2/imgproc.hpp>
#include <opencv2/imgcodecs.hpp>
#if CV_VERSION_MAJOR >= 5
#include <opencv2/features.hpp>
#include <opencv2/geometry.hpp>
#include <opencv2/calib.hpp>
#else
#include <opencv2/features2d.hpp>
#include <opencv2/calib3d.hpp>
#endif
#include <algorithm>
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
inline void require(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}
inline void gray8(const cv::Mat& image) {
    require(!image.empty() && image.type() == CV_8UC1, "expected nonempty CV_8UC1");
}
inline double iou(const cv::Mat& a, const cv::Mat& b) {
    gray8(a); gray8(b); require(a.size() == b.size(), "mask size mismatch");
    cv::Mat both, either;
    cv::bitwise_and(a, b, both); cv::bitwise_or(a, b, either);
    const int count = cv::countNonZero(either);
    return count ? double(cv::countNonZero(both))/count : 1.0;
}
inline void version() { std::cout << "OpenCV " << CV_VERSION << '\n'; }
