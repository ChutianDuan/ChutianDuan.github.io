#include "common.hpp"
cv::Mat planeMap(const std::vector<cv::Point2f>& image,const std::vector<cv::Point2f>& plane) {
    require(image.size()==plane.size() && image.size()>=4,"need paired points");
    for(const auto* points:{&image,&plane}) {
        for(auto p:*points) require(std::isfinite(p.x)&&std::isfinite(p.y),"nonfinite correspondence");
        std::vector<cv::Point2f> hull; cv::convexHull(*points,hull);
        require(cv::contourArea(hull)>1e-3,"collinear/degenerate correspondences");
    }
    cv::Mat H=cv::findHomography(image,plane,0);
    require(!H.empty() && cv::checkRange(H),"invalid homography"); return H;
}
int main() {
    try {
        version();
        cv::Mat K=cv::Mat(cv::Matx<double,3,3>(900,0,640,0,900,480,0,0,1));
        cv::Vec3d rotation(0.35,-0.2,0.08),translation(0,0,600);
        std::vector<cv::Point3f> board{{-100,-80,0},{100,-80,0},{100,80,0},{-100,80,0}};
        std::vector<cv::Point2f> image,plane{{-100,-80},{100,-80},{100,80},{-100,80}},undistorted;
        cv::Mat D=cv::Mat(cv::Matx<double,1,5>(-0.12,0.03,0.001,0,0));
        cv::projectPoints(board,rotation,translation,K,D,image);
        cv::undistortPoints(image,undistorted,K,D,cv::noArray(),K);
        cv::Mat H=planeMap(undistorted,plane);
        // Independent test points are not used to estimate H.
        std::vector<cv::Point3f> points{{-30,15,0},{30,15,0}},raised{{-30,15,20},{30,15,20}};
        std::vector<cv::Point2f> observed,ideal,mapped;
        auto measure=[&](const std::vector<cv::Point3f>& p) {
            cv::projectPoints(p,rotation,translation,K,D,observed);
            cv::undistortPoints(observed,ideal,K,D,cv::noArray(),K);
            cv::perspectiveTransform(ideal,mapped,H);
            return cv::norm(mapped[1]-mapped[0]);
        };
        const double flat=measure(points),wrongPlane=measure(raised);
        require(std::abs(flat-60)<0.001,"planar length recovery >0.001mm");
        require(std::abs(wrongPlane-60)>1,"height should expose mapping error");
        bool rejected=false;
        try {planeMap({{0,0},{1,1},{2,2},{3,3}},plane);} catch(const std::runtime_error&) {rejected=true;}
        require(rejected,"collinear mapping accepted");
        std::cout<<"independent plane length="<<flat<<" mm, raised 20mm apparent length="<<wrongPlane<<" mm\n";
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
