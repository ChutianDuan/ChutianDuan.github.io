#include "common.hpp"
int main() {
    try {
        version();
        cv::Mat image(6,10,CV_8U,cv::Scalar(7));
        cv::Mat roi=image(cv::Rect(2,1,4,3));
        require(!roi.isContinuous(),"test ROI must have padding between rows");
        int sum=0;
        for(int y=0;y<roi.rows;++y) {
            const auto* row=roi.ptr<unsigned char>(y);
            for(int x=0;x<roi.cols;++x) sum+=row[x];
        }
        require(sum==84,"row-wise ROI traversal");
        cv::Mat shallow=roi, owned=roi.clone();
        image.setTo(99);
        require(shallow.at<unsigned char>(0,0)==99,"alias observes overwrite");
        require(owned.at<unsigned char>(0,0)==7 && owned.isContinuous(),"snapshot stays valid");
        // Padded SDK-like buffer: header DOES NOT own vector memory.
        std::vector<unsigned char> sdk(3*16,0);
        cv::Mat external(3,4,CV_8UC1,sdk.data(),16);
        external.setTo(21);
        cv::Mat handedOff=external.clone(); // Must finish before SDK returns/reuses the buffer.
        std::fill(sdk.begin(),sdk.end(),0);
        require(cv::countNonZero(external)==0,"SDK reuse changes aliases");
        require(cv::countNonZero(handedOff==21)==12,"owned handoff survives reuse");
        std::cout<<"ROI step="<<roi.step[0]<<" logical row bytes="<<roi.cols*roi.elemSize()
                 <<" ROI sum="<<sum<<" safe snapshot=21\n";
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
