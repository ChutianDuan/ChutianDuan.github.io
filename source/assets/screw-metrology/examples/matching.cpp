#include "common.hpp"
#include <optional>
std::vector<cv::Point> templatePeaks(const cv::Mat& image,const cv::Mat& templ) {
    gray8(image); gray8(templ);
    require(templ.cols<=image.cols && templ.rows<=image.rows,"template too large");
    cv::Scalar mean,sd; cv::meanStdDev(templ,mean,sd);
    require(sd[0]>1,"constant template has no useful variance");
    cv::Mat scores; cv::matchTemplate(image,templ,scores,cv::TM_CCOEFF_NORMED);
    std::vector<cv::Point> peaks;
    for(int i=0;i<16;++i) {
        double best; cv::Point p; cv::minMaxLoc(scores,nullptr,&best,nullptr,&p);
        if(!std::isfinite(best) || best<0.99) break;
        peaks.push_back(p);
        cv::Rect suppress(p.x-templ.cols/2,p.y-templ.rows/2,templ.cols,templ.rows);
        suppress &= cv::Rect(0,0,scores.cols,scores.rows);
        scores(suppress).setTo(-1);
    }
    return peaks;
}
std::optional<cv::Mat> locateORB(const cv::Mat& a,const cv::Mat& b) {
    gray8(a); gray8(b);
    auto orb=cv::ORB::create(1800);
    std::vector<cv::KeyPoint> ka,kb; cv::Mat da,db;
    orb->detectAndCompute(a,cv::noArray(),ka,da);
    orb->detectAndCompute(b,cv::noArray(),kb,db);
    if(da.empty() || db.empty() || db.rows<2) return std::nullopt;
    std::vector<std::vector<cv::DMatch>> knn;
    cv::BFMatcher(cv::NORM_HAMMING).knnMatch(da,db,knn,2);
    std::vector<cv::DMatch> reverse;
    cv::BFMatcher(cv::NORM_HAMMING).match(db,da,reverse);
    std::vector<cv::Point2f> pa,pb;
    for(const auto& pair:knn) if(pair.size()==2 && pair[0].distance<0.75f*pair[1].distance
        && reverse[pair[0].trainIdx].trainIdx==pair[0].queryIdx) {
        pa.push_back(ka[pair[0].queryIdx].pt); pb.push_back(kb[pair[0].trainIdx].pt);
    }
    if(pa.size()<12) return std::nullopt;
    // Refine matched positions on original-resolution gray images, not on descriptor bytes.
    const auto criteria=cv::TermCriteria(cv::TermCriteria::COUNT|cv::TermCriteria::EPS,30,0.01);
    cv::cornerSubPix(a,pa,{3,3},{-1,-1},criteria);
    cv::cornerSubPix(b,pb,{3,3},{-1,-1},criteria);
    cv::Mat inliers; cv::Mat H=cv::findHomography(pa,pb,cv::RANSAC,1.5,inliers);
    const int n=cv::countNonZero(inliers);
    if(H.empty() || !cv::checkRange(H) || n<12 || n<0.6*pa.size()) return std::nullopt;
    // Also require inliers to cover a region, not just one repeated local feature.
    std::vector<cv::Point2f> kept,hull;
    for(int i=0;i<inliers.rows;++i) if(inliers.at<unsigned char>(i)) kept.push_back(pa[i]);
    cv::convexHull(kept,hull);
    if(cv::contourArea(hull)<0.15*a.total()) return std::nullopt;
    return H;
}
int main() {
    try {
        version(); cv::setRNGSeed(7); cv::RNG rng(7);
        cv::Mat templ(28,36,CV_8U); rng.fill(templ,cv::RNG::UNIFORM,30,230);
        cv::Mat canvas(170,240,CV_8U,cv::Scalar(20));
        templ.copyTo(canvas(cv::Rect(20,30,36,28))); templ.copyTo(canvas(cv::Rect(145,100,36,28)));
        auto peaks=templatePeaks(canvas,templ);
        require(peaks.size()==2,"two template instances");
        for(cv::Point p: {cv::Point(20,30),cv::Point(145,100)})
            require(std::find(peaks.begin(),peaks.end(),p)!=peaks.end(),"template location error");
        cv::Mat blank(canvas.size(),CV_8U,cv::Scalar(20));
        require(templatePeaks(blank,templ).empty(),"no template match");
        bool rejected=false;
        try {templatePeaks(canvas,cv::Mat(20,20,CV_8U,cv::Scalar(40)));}
        catch(const std::runtime_error&) {rejected=true;}
        require(rejected,"constant-template rejection");
        cv::Mat object(360,420,CV_8U,cv::Scalar(80));
        for(int i=0;i<450;++i) {
            cv::Point p(rng.uniform(12,408),rng.uniform(12,348));
            cv::circle(object,p,rng.uniform(2,8),rng.uniform(0,256),cv::FILLED);
        }
        cv::putText(object,"PART 42",{45,190},cv::FONT_HERSHEY_SIMPLEX,1.5,245,3);
        cv::Mat truth=cv::Mat(cv::Matx<double,3,3>(0.98,-0.035,26,0.025,1.01,19,0.00004,-0.00003,1));
        cv::Mat scene; cv::warpPerspective(object,scene,truth,{480,420});
        auto H=locateORB(object,scene); require(H.has_value(),"ORB match missing");
        std::vector<cv::Point2f> corners{{0,0},{419,0},{419,359},{0,359}},expected,actual;
        cv::perspectiveTransform(corners,expected,truth); cv::perspectiveTransform(corners,actual,*H);
        double maxError=0;
        for(int i=0;i<4;++i) maxError=std::max(maxError,cv::norm(actual[i]-expected[i]));
        require(maxError<3.0,"homography corner error >3px");
        require(!locateORB(object,cv::Mat(scene.size(),CV_8U,cv::Scalar(80))),"blank ORB scene accepted");
        std::cout<<"template instances="<<peaks.size()<<" max ORB corner error="<<maxError<<" px\n";
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
