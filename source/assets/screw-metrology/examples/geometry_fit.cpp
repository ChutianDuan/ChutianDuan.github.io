#include "common.hpp"
struct Circle {cv::Point2d center; double radius;};
Circle fitCircle(const std::vector<cv::Point2f>& points) {
    require(points.size()>=3,"circle needs >=3 points");
    cv::Mat A(static_cast<int>(points.size()),3,CV_64F),b(A.rows,1,CV_64F),x;
    for(int i=0;i<A.rows;++i) {
        const auto p=points[i]; A.at<double>(i,0)=2*p.x; A.at<double>(i,1)=2*p.y;
        A.at<double>(i,2)=1; b.at<double>(i)=p.x*p.x+p.y*p.y;
    }
    cv::Mat singular; cv::SVD::compute(A,singular);
    require(singular.at<double>(2)>1e-9*singular.at<double>(0),"collinear circle samples");
    require(cv::solve(A,b,x,cv::DECOMP_SVD),"circle solve");
    cv::Point2d center(x.at<double>(0),x.at<double>(1));
    const double r2=x.at<double>(2)+center.dot(center);
    require(std::isfinite(r2) && r2>0,"invalid radius"); return {center,std::sqrt(r2)};
}
Circle robustCircle(const std::vector<cv::Point2f>& points) {
    cv::RNG rng(29); std::vector<cv::Point2f> best;
    for(int k=0;k<200;++k) {
        std::vector<cv::Point2f> sample;
        for(int i=0;i<3;++i) sample.push_back(points[rng.uniform(0,static_cast<int>(points.size()))]);
        try {
            Circle c=fitCircle(sample); std::vector<cv::Point2f> inliers;
            for(auto p:points) if(std::abs(cv::norm(cv::Point2d(p)-c.center)-c.radius)<0.5) inliers.push_back(p);
            if(inliers.size()>best.size()) best=inliers;
        } catch(const std::runtime_error&) {} // Degenerate sample, try another triplet.
    }
    require(best.size()>=points.size()*0.7,"insufficient circle consensus"); return fitCircle(best);
}
int main() {
    try {
        version(); const double pi=std::acos(-1.0); cv::RNG rng(9);
        std::vector<cv::Point2f> linePoints;
        for(int x=-50;x<=50;++x) linePoints.emplace_back(x,0.2*x+10+rng.gaussian(0.05));
        for(int i=0;i<8;++i) linePoints.emplace_back(i*4,100+i*5);
        cv::Vec4f l2,robust; cv::fitLine(linePoints,l2,cv::DIST_L2,0,0.01,0.01);
        cv::fitLine(linePoints,robust,cv::DIST_WELSCH,0,0.01,0.01);
        const double slope=robust[1]/robust[0]; require(std::abs(slope-0.2)<0.01,"robust line slope");
        std::vector<cv::Point2f> rim;
        for(int i=0;i<120;++i) {
            double a=i*2*pi/120; rim.emplace_back(120+40*std::cos(a)+rng.gaussian(0.05),
                                                               80+40*std::sin(a)+rng.gaussian(0.05));
        }
        auto ellipse=cv::fitEllipse(rim);
        require(std::abs((ellipse.size.width+ellipse.size.height)/4-40)<0.1,"ellipse radius");
        for(int i=0;i<12;++i) rim.emplace_back(210+i,170+i);
        auto naive=fitCircle(rim),circle=robustCircle(rim);
        require(cv::norm(circle.center-cv::Point2d(120,80))<0.1 && std::abs(circle.radius-40)<0.1,
                "robust circle recovery");
        bool rejected=false;
        try {fitCircle({{0,0},{1,1},{2,2}});} catch(const std::runtime_error&) {rejected=true;}
        require(rejected,"collinear circle must be rejected");
        std::cout<<"line slope L2="<<l2[1]/l2[0]<<" robust="<<slope
                 <<" circle radius naive="<<naive.radius<<" robust="<<circle.radius
                 <<" center error="<<cv::norm(circle.center-cv::Point2d(120,80))<<" px\n";
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
