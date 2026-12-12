#include "common.hpp"
struct Detection {cv::Point2d shift; int count; cv::Mat mask;};
Detection inspect(const cv::Mat& reference,const cv::Mat& current) {
    gray8(reference); gray8(current); require(reference.size()==current.size(),"image size mismatch");
    require(reference.cols>=240 && reference.rows>=200,"experiment expects at least 240x200 pixels");
    cv::Scalar mean,sd; cv::meanStdDev(reference,mean,sd);
    require(sd[0]>5,"reference has insufficient contrast");
    cv::Mat a,b; reference.convertTo(a,CV_32F); current.convertTo(b,CV_32F);
    double response=0; const auto coarse=cv::phaseCorrelate(a,b,cv::noArray(),&response);
    require(response>0.4 && cv::norm(coarse)<10,"registration rejected");
    // This experiment uses integer shifts: refine the coarse phase peak with local NCC.
    // Keep the original pixels; do not round a real subpixel motion without validating residuals.
    cv::Rect patch(20,20,reference.cols-40,reference.rows-40);
    const int dx=cvRound(coarse.x),dy=cvRound(coarse.y);
    cv::Rect search(patch.x+dx-2,patch.y+dy-2,patch.width+4,patch.height+4);
    require((search & cv::Rect(0,0,current.cols,current.rows))==search,"search outside image");
    cv::Mat scores; cv::matchTemplate(current(search),reference(patch),scores,cv::TM_CCOEFF_NORMED);
    double score; cv::Point peak; cv::minMaxLoc(scores,nullptr,&score,nullptr,&peak);
    require(score>0.9,"local NCC rejected");
    const cv::Point2d shift(search.x+peak.x-patch.x,search.y+peak.y-patch.y);
    cv::Mat affine=cv::Mat(cv::Matx<double,2,3>(1,0,-shift.x,0,1,-shift.y));
    cv::Mat aligned,valid;
    cv::warpAffine(b,aligned,affine,a.size(),cv::INTER_LINEAR,cv::BORDER_CONSTANT,0);
    cv::warpAffine(cv::Mat(a.size(),CV_8U,cv::Scalar(255)),valid,affine,a.size(),cv::INTER_NEAREST);
    cv::erode(valid,valid,cv::Mat(),{-1,-1},2);
    // Stable background estimates additive offset; defects are confined to part neighbourhood.
    cv::Mat support=cv::Mat::zeros(a.size(),CV_8U); support(cv::Rect(40,40,180,140)).setTo(255);
    cv::Mat background; cv::bitwise_not(support,background); cv::bitwise_and(background,valid,background);
    const double offset=cv::mean(aligned-a,background)[0];
    cv::Mat residual; cv::absdiff(aligned-offset,a,residual);
    cv::Mat mask; cv::compare(residual,30,mask,cv::CMP_GT);
    cv::bitwise_and(mask,valid,mask); cv::bitwise_and(mask,support,mask);
    cv::Mat labels,stats,centers;
    const int count=cv::connectedComponentsWithStats(mask,labels,stats,centers,8,CV_32S);
    cv::Mat kept=cv::Mat::zeros(mask.size(),CV_8U); int accepted=0;
    for(int i=1;i<count;++i) if(stats.at<int>(i,cv::CC_STAT_AREA)>=8) {
        kept.setTo(255,labels==i); ++accepted;
    }
    return {shift,accepted,kept};
}
int main() {
    try {
        version(); cv::Mat reference(220,260,CV_8U,cv::Scalar(30));
        cv::rectangle(reference,{60,60,140,100},140,cv::FILLED);
        cv::RNG rng(47);
        for(int i=0;i<40;++i) cv::circle(reference,{rng.uniform(75,185),rng.uniform(75,145)},2,
                                       rng.uniform(160,210),cv::FILLED);
        cv::Mat faulty=reference.clone();
        cv::rectangle(faulty,{60,95,10,16},30,cv::FILLED); // missing material
        cv::rectangle(faulty,{200,110,8,14},140,cv::FILLED); // burr
        cv::line(faulty,{100,85},{155,85},45,3); // simulated dark scratch
        cv::Mat move=cv::Mat(cv::Matx<double,2,3>(1,0,3,0,1,-2));
        auto acquire=[&](const cv::Mat& source) {
            cv::Mat frame; cv::warpAffine(source,frame,move,source.size(),cv::INTER_LINEAR,cv::BORDER_CONSTANT,30);
            frame.convertTo(frame,CV_8U,1,12); return frame;
        };
        auto clean=inspect(reference,acquire(reference)),defect=inspect(reference,acquire(faulty));
        require(clean.count==0,"shift/brightness alone must not report defect");
        require(defect.count==3,"must find missing material, burr, scratch");
        for(auto p: {cv::Point(65,102),cv::Point(203,117),cv::Point(125,85)})
            require(defect.mask.at<unsigned char>(p)!=0,"missed seeded defect");
        require(cv::norm(defect.shift-cv::Point2d(3,-2))<0.5,"translation error >0.5px");
        bool rejected=false;
        try {inspect(cv::Mat(reference.size(),CV_8U,cv::Scalar(50)),reference);}
        catch(const std::runtime_error&) {rejected=true;}
        require(rejected,"low-information reference accepted");
        std::cout<<"estimated shift="<<defect.shift<<" clean regions="<<clean.count
                 <<" defect regions="<<defect.count<<" pixels="<<cv::countNonZero(defect.mask)<<'\n';
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
