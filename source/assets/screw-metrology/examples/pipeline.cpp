#include "common.hpp"
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <exception>
#include <filesystem>
#include <mutex>
#include <thread>
using Clock=std::chrono::steady_clock;
struct Frame {
    std::uint64_t id;
    Clock::time_point captured;
    std::string recipe,calibration;
    cv::Mat image; // Queue owns a snapshot, never an SDK alias.
};
class Queue {
    const std::size_t capacity;
    std::deque<Frame> data;
    std::mutex mutex;
    std::condition_variable ready;
    bool closed=false;
public:
    explicit Queue(std::size_t n):capacity(n) {require(n>0,"zero capacity");}
    bool push(Frame frame) {
        std::lock_guard<std::mutex> lock(mutex);
        if(closed || data.size()==capacity) return false; // Lossless inspection must signal fault upstream.
        data.push_back(std::move(frame)); ready.notify_one(); return true;
    }
    bool pop(Frame& frame) {
        std::unique_lock<std::mutex> lock(mutex);
        ready.wait(lock,[&]{return closed || !data.empty();});
        if(data.empty()) return false;
        frame=std::move(data.front()); data.pop_front(); return true;
    }
    void close() {std::lock_guard<std::mutex> lock(mutex);closed=true;ready.notify_all();}
};
std::string evaluate(const Frame& f,Clock::time_point now) {
    gray8(f.image);
    if(f.recipe!="part-A-v1" || f.calibration!="plane-v1") return "NOT_EVALUATED:version";
    if(now<f.captured || now-f.captured>std::chrono::milliseconds(100)) return "NOT_EVALUATED:stale";
    return cv::mean(f.image)[0]>100 ? "OK" : "NG"; // Illustrative brightness recipe, not dimensional inspection.
}
double quantile(std::vector<double> values,double p) {
    require(!values.empty() && p>0 && p<=1,"invalid quantile");
    std::sort(values.begin(),values.end());
    return values[static_cast<std::size_t>(std::ceil(p*values.size()))-1]; // nearest-rank
}
// Portable evidence bundle: PNG pixels + FileStorage YAML. Timestamp age is logical replay metadata.
void record(const std::filesystem::path& directory) {
    require(!std::filesystem::exists(directory),"record directory already exists; choose a new directory");
    std::filesystem::create_directories(directory);
    for(int id=1;id<=3;++id) {
        const auto now=Clock::now(); const int ageMs=id==3 ? 101 : 10;
        Frame f{static_cast<std::uint64_t>(id),now-std::chrono::milliseconds(ageMs),
                "part-A-v1","plane-v1",cv::Mat(24,32,CV_8U,cv::Scalar(id==2 ? 40:160))};
        const std::string stem="frame-"+std::to_string(id),image=stem+".png";
        require(cv::imwrite((directory/image).string(),f.image),"record image write failed");
        cv::FileStorage fs((directory/(stem+".yaml")).string(),cv::FileStorage::WRITE);
        require(fs.isOpened(),"record metadata open failed");
        fs<<"id"<<id<<"image"<<image<<"recipe"<<f.recipe<<"calibration"<<f.calibration
          <<"age_ms"<<ageMs<<"status"<<evaluate(f,now);
    }
}
void replay(const std::filesystem::path& directory) {
    std::vector<std::filesystem::path> files;
    for(const auto& entry:std::filesystem::directory_iterator(directory))
        if(entry.path().extension()==".yaml") files.push_back(entry.path());
    std::sort(files.begin(),files.end()); require(!files.empty(),"no replay records");
    for(const auto& path:files) {
        cv::FileStorage fs(path.string(),cv::FileStorage::READ); require(fs.isOpened(),"metadata read");
        for(const char* key:{"id","image","recipe","calibration","age_ms","status"})
            require(!fs[key].empty(),std::string("missing metadata: ")+key);
        int id=0,age=0; std::string image,recipe,calibration,expected;
        fs["id"]>>id; fs["age_ms"]>>age; fs["image"]>>image;
        fs["recipe"]>>recipe; fs["calibration"]>>calibration; fs["status"]>>expected;
        require(id>0 && age>=0 && age<=60000,"invalid replay id/age");
        require(std::filesystem::path(image).filename()==image,"image must be a local filename");
        const auto now=Clock::now();
        Frame f{static_cast<std::uint64_t>(id),now-std::chrono::milliseconds(age),recipe,calibration,
                cv::imread((directory/image).string(),cv::IMREAD_GRAYSCALE)};
        const std::string status=evaluate(f,now); require(status==expected,"replay result mismatch");
        std::cout<<"replay frame="<<id<<" status="<<status<<'\n';
    }
}
int main(int argc,char** argv) {
    try {
        if(argc==3 && std::string(argv[1])=="--record") {record(argv[2]);return 0;}
        if(argc==3 && std::string(argv[1])=="--replay") {replay(argv[2]);return 0;}
        if(argc==2 && std::string(argv[1])=="--roundtrip") {
            const auto directory=std::filesystem::temp_directory_path()/
                ("opencv-notes-replay-"+std::to_string(Clock::now().time_since_epoch().count()));
            record(directory); replay(directory); std::filesystem::remove_all(directory); return 0;
        }
        require(argc==1,"usage: pipeline [--record DIR | --replay DIR | --roundtrip]");

        version(); Queue queue(2); const auto start=Clock::now();
        // Offline acquisition: encode and decode one local synthetic image in memory.
        cv::Mat sdk(24,32,CV_8U,cv::Scalar(160)); std::vector<unsigned char> png;
        require(cv::imencode(".png",sdk,png),"PNG encode");
        cv::Mat decoded=cv::imdecode(png,cv::IMREAD_GRAYSCALE); gray8(decoded);
        Frame f{1,start,"part-A-v1","plane-v1",decoded.clone()};
        require(queue.push(f),"first enqueue"); f.id=2; require(queue.push(f),"second enqueue");
        f.id=3; require(!queue.push(f),"full queue must refuse, never silently overwrite");
        decoded.setTo(0); // Queued frames retain their original pixels.
        queue.close(); require(!queue.push(f),"closed queue accepted frame");
        std::vector<std::uint64_t> ids; std::vector<double> algorithmUs;
        std::exception_ptr workerError;
        std::thread worker([&]{
            try {
                Frame item;
                while(queue.pop(item)) {
                    const auto begin=Clock::now();
                    // Fixed logical acquisition time removes scheduler timing from freshness tests.
                    require(evaluate(item,start+std::chrono::milliseconds(10))=="OK","frame handoff");
                    algorithmUs.push_back(std::chrono::duration<double,std::micro>(Clock::now()-begin).count());
                    ids.push_back(item.id);
                }
            } catch(...) {workerError=std::current_exception();}
        });
        worker.join(); if(workerError) std::rethrow_exception(workerError);
        require(ids==std::vector<std::uint64_t>{1,2},"FIFO/order/drain");
        require(evaluate(f,start+std::chrono::milliseconds(101))=="NOT_EVALUATED:stale","stale result accepted");
        Frame dark=f; dark.image=cv::Mat(24,32,CV_8U,cv::Scalar(40));
        require(evaluate(dark,start)=="NG","dark frame must fail brightness recipe");
        f.recipe="wrong"; require(evaluate(f,start)=="NOT_EVALUATED:version","recipe mismatch");
        f.recipe="part-A-v1"; f.calibration="wrong";
        require(evaluate(f,start)=="NOT_EVALUATED:version","calibration mismatch");
        require(quantile({1,2,3,4,100},0.95)==100,"nearest-rank percentile");
        Queue empty(1); empty.close(); Frame item;
        require(!empty.pop(item),"closed empty queue termination");
        std::cout<<"processed="<<ids.size()<<" overflow rejected=1 stale rejected=1"
                 <<" algorithm P95="<<quantile(algorithmUs,0.95)<<" us"
                 <<" P99="<<quantile(algorithmUs,0.99)<<" us (2 samples, demonstration only)\n";
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
