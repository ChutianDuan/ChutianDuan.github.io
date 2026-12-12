#include "common.hpp"

cv::Mat segment(const cv::Mat& image) {
    gray8(image);
    cv::Mat mask;
    cv::threshold(image, mask, 100, 255, cv::THRESH_BINARY_INV);
    return mask;
}
int main() {
    try {
        version(); cv::RNG rng(20261020);
        cv::Mat truth = cv::Mat::zeros(200, 260, CV_8U);
        cv::rectangle(truth, {50, 70, 160, 60}, 255, cv::FILLED);
        cv::Mat clean(truth.size(), CV_8U, cv::Scalar(180)); clean.setTo(40, truth);
        const double baseline = iou(segment(clean), truth);
        cv::Mat bright, saturated, blurred, noisy;
        clean.convertTo(bright, CV_8U, 1, 80);
        clean.convertTo(saturated, CV_8U, 1, 240);
        cv::GaussianBlur(clean, blurred, {31,31}, 8);
        cv::Mat noise(clean.size(), CV_32F), signal;
        rng.fill(noise, cv::RNG::NORMAL, 0, 20);
        clean.convertTo(signal, CV_32F); signal += noise; signal.convertTo(noisy, CV_8U);
        require(baseline == 1.0, "baseline segmentation");
        require(iou(segment(bright), truth) < 0.01, "brightness must expose fixed threshold failure");
        double lo, hi; cv::minMaxLoc(saturated, &lo, &hi);
        require(hi-lo == 0, "saturation destroys contrast");
        std::cout << "IoU clean=" << baseline << " bright=" << iou(segment(bright),truth)
                  << " noisy=" << iou(segment(noisy),truth)
                  << " blurred=" << iou(segment(blurred),truth) << '\n';
        // Flat field: dark subtraction followed by gain correction in float, no per-image min/max.
        cv::Mat field(clean.size(), CV_32F);
        for (int y=0;y<field.rows;++y) for(int x=0;x<field.cols;++x)
            field.at<float>(y,x)=0.55f+0.45f*x/(field.cols-1);
        cv::Mat cleanFloat; clean.convertTo(cleanFloat,CV_32F);
        cv::Mat observed=cleanFloat.mul(field)+10, corrected;
        cv::divide(observed-10,field,corrected); corrected.convertTo(corrected,CV_8U);
        require(iou(segment(corrected),truth)>0.999, "flat-field recovery");
        // Two touching disks form ONE connected region but TWO distance peaks.
        cv::Mat touching=cv::Mat::zeros(200,260,CV_8U);
        cv::circle(touching,{90,100},38,255,cv::FILLED);
        cv::circle(touching,{160,100},38,255,cv::FILLED);
        cv::Mat labels, distance, peaks;
        require(cv::connectedComponents(touching,labels)==2, "one foreground component");
        cv::distanceTransform(touching,distance,cv::DIST_L2,5);
        cv::minMaxLoc(distance,nullptr,&hi);
        cv::compare(distance,0.7*hi,peaks,cv::CMP_GT);
        int seeds=cv::connectedComponents(peaks,labels);
        require(seeds==3,"two automatic distance seeds");
        labels += 1; // 1 background; object seeds 2 and 3; unknown belt 0.
        cv::Mat expanded, unknown;
        cv::dilate(touching,expanded,cv::Mat(),{-1,-1},2);
        cv::subtract(expanded,peaks,unknown); labels.setTo(0,unknown);
        cv::Mat bgr; cv::cvtColor(touching,bgr,cv::COLOR_GRAY2BGR);
        cv::watershed(bgr,labels);
        require(cv::countNonZero(labels==2)>2000 && cv::countNonZero(labels==3)>2000,
                "watershed must retain both objects");
        for (const cv::Mat& bad : {cv::Mat(), cv::Mat(5,5,CV_16U)}) {
            bool rejected=false;
            try { segment(bad); } catch(const std::runtime_error&) { rejected=true; }
            require(rejected,"empty/wrong-type input rejection");
        }
        std::cout << "flat-field IoU=" << iou(segment(corrected),truth)
                  << " watershed objects=" << seeds-1 << "\n";
    } catch (const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
}
