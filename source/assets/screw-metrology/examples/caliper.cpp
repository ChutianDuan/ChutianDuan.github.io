#include "common.hpp"
#include <optional>
// +1: dark -> bright. Return index along profile, not an image coordinate.
std::optional<double> edge(const std::vector<double>& v,int polarity,double minGradient=5) {
    if(v.size()<7 || (polarity!=1 && polarity!=-1)) return std::nullopt;
    std::vector<double> g(v.size(),0);
    for(std::size_t i=1;i+1<v.size();++i) g[i]=polarity*(v[i+1]-v[i-1])*0.5;
    const int k=static_cast<int>(std::max_element(g.begin()+2,g.end()-2)-g.begin());
    if(g[k]<minGradient) return std::nullopt;
    // Distinct strong peak away from the fitted lobe means ambiguous correspondence.
    for(int i=2;i<static_cast<int>(g.size())-2;++i)
        if(std::abs(i-k)>3 && g[i]>g[k]*0.9) return std::nullopt;
    const double curvature=g[k-1]-2*g[k]+g[k+1];
    if(curvature>=-1e-8) return std::nullopt;
    const double delta=0.5*(g[k-1]-g[k+1])/curvature;
    if(std::abs(delta)>0.75) return std::nullopt;
    return k+delta;
}
std::vector<double> profile(double position,double sigma,double contrast) {
    std::vector<double> v(41);
    for(int i=0;i<41;++i) v[i]=60+contrast*0.5*(1+std::erf((i-position)/(sigma*std::sqrt(2.0))));
    return v;
}
int main() {
    try {
        version(); cv::RNG rng(42); std::vector<double> locations;
        double maxError=0;
        for(int i=0;i<21;++i) {
            auto v=profile(i==20 ? 25.3 : 20.3,1.2,140);
            auto p=edge(v,1); require(p.has_value(),"expected edge"); locations.push_back(*p);
        }
        std::sort(locations.begin(),locations.end());
        require(std::abs(locations[10]-20.3)<0.05,"median caliper location");
        for(double sigma: {0.8,1.2,2.5}) {
            double squared=0;
            for(int i=0;i<100;++i) {
                auto v=profile(20.3,sigma,140);
                for(auto& x:v) x+=rng.gaussian(0.3);
                auto p=edge(v,1); require(p.has_value(),"noisy edge lost");
                squared+=(*p-20.3)*(*p-20.3); maxError=std::max(maxError,std::abs(*p-20.3));
            }
            std::cout<<"sigma="<<sigma<<" noisy edge RMSE="<<std::sqrt(squared/100)<<" px\n";
        }
        require(maxError<0.3,"synthetic edge error >0.3px");
        require(!edge(profile(20.3,2,1),1),"low contrast accepted");
        require(!edge(profile(20.3,1,140),-1),"wrong polarity accepted");
        require(!edge(std::vector<double>(41,255),1),"saturated profile accepted");
        require(!edge({1,2,3},1),"too short profile accepted");
        std::vector<double> multi(41,40);
        for(int i=10;i<18;++i) multi[i]=180;
        for(int i=27;i<35;++i) multi[i]=180;
        require(!edge(multi,1),"ambiguous double edge accepted");
        std::cout<<"median with one displaced scan="<<locations[10]<<" px\n";
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
