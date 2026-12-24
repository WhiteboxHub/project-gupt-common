#include <gupt/network/MessageStream.h>
#include <gupt/protocol/ScreenshotBridge.h>
#include <gupt/lifecycle/BackendContracts.h>
#include <gupt/capture/FrameContracts.h>
#include <iostream>
#include <fstream>
#include <filesystem>
#include <gupt/network/P2PContracts.h>
using namespace gupt::shared;
using namespace gupt::core::ipc;
#define CHECK(x) do { if(!(x)) { std::cerr << "Failed: " << #x << "\n"; return 1; } } while(false)
int main(int argc,char** argv) {
    auto data=SerializeClipboardText("abc");
    CHECK(data==std::vector<uint8_t>({8,3,0,0,0,'a','b','c'}));
    MessageStream stream; unsigned received=0;
    auto cb=[&](MessageType type,const std::vector<uint8_t>& payload){ if(type==MessageType::ClipboardText && payload==std::vector<uint8_t>({'a','b','c'})) ++received; };
    CHECK(stream.Feed(data.data(),2,cb)); CHECK(received==0);
    CHECK(stream.Feed(data.data()+2,data.size()-2,cb)); CHECK(received==1);
    auto doubled=data; doubled.insert(doubled.end(),data.begin(),data.end());
    CHECK(stream.Feed(doubled.data(),doubled.size(),cb)); CHECK(received==3);
    uint8_t invalid[]={8,255,255,255,255}; CHECK(!stream.Feed(invalid,5,cb));
    CHECK(stream.Feed(data.data(),data.size(),cb)); CHECK(received==4);
    auto decoded=DeserializeMessages(doubled); CHECK(decoded.size()==2);
    KeyboardEvent key{0x1234,true}; auto k=SerializeMessage(MessageType::KeyboardEvent,key);
    CHECK(k==std::vector<uint8_t>({5,3,0,0,0,0x34,0x12,1}));
    auto recording = SerializeRecordingState(true);
    CHECK(recording == std::vector<uint8_t>({22,1,0,0,0,1}));
    auto recordingMessages = DeserializeMessages(recording);
    CHECK(recordingMessages.size() == 1);
    CHECK(recordingMessages[0].first == MessageType::RecordingState);
    bool isRecording = false;
    CHECK(ParseRecordingState(recordingMessages[0].second, isRecording) && isRecording);
    auto stoppedRecording = SerializeRecordingState(false);
    CHECK(stoppedRecording == std::vector<uint8_t>({22,1,0,0,0,0}));
    auto invalidRecordingState = std::vector<uint8_t>({2});
    CHECK(!ParseRecordingState(invalidRecordingState, isRecording));
    CHECK(!ParseRecordingState(std::vector<uint8_t>(), isRecording));
    auto hello=EncodeBridgeFrame(BridgeMessageType::Hello,{'{','}'});
    CHECK(hello==std::vector<uint8_t>({0x54,0x50,0x55,0x47,1,0,1,0,2,0,0,0,'{','}'}));
    BridgeFrameHeader hdr{kBridgeMagic,1,1,2}; std::string error; CHECK(ValidateBridgeHeader(hdr,error));
    hdr.payloadSize=kMaxBridgePayloadBytes+1; CHECK(!ValidateBridgeHeader(hdr,error));
    BridgeScreenshotResult result; result.format="png"; result.width=1;result.height=1;result.imageBytes={42};
    auto response=EncodeScreenshotResponsePayload("one",result);
    CHECK(ReadU32LE(response.data())+5==response.size()); CHECK(response.back()==42);
    int value=0; CHECK(!ExtractJsonInt("{\"quality\":999999999999999}","quality",value));
    CHECK(gupt::core::lifecycle::BackendManagerConfig{}.port==8765);
    auto offer=SerializeWebRtcOffer("sess","host","v=0\r\n");
    auto msgs=DeserializeMessages(offer); CHECK(msgs.size()==1 && msgs[0].first==MessageType::WebRtcOffer);
    std::string session,role,sdp,mid,ufrag,candidate; int32_t line=0;
    CHECK(ParseWebRtcSdp(msgs[0].second,session,role,sdp));
    CHECK(session=="sess" && role=="host" && sdp=="v=0\r\n");
    auto invalidSdp=msgs[0].second;invalidSdp.push_back(0);CHECK(!ParseWebRtcSdp(invalidSdp,session,role,sdp));
    CHECK(SerializeWebRtcOffer("s","host",std::string(65537,'x')).empty());
    auto ice=SerializeWebRtcCandidate("sess","controller","0",-1,"ufrag","candidate:test");
    msgs=DeserializeMessages(ice);CHECK(msgs.size()==1 && msgs[0].first==MessageType::WebRtcCandidate);
    CHECK(ParseWebRtcCandidate(msgs[0].second,session,role,mid,line,ufrag,candidate));
    CHECK(session=="sess" && role=="controller" && mid=="0" && line==-1 && ufrag=="ufrag" && candidate=="candidate:test");
    CHECK(SerializeWebRtcCandidate("s","host","0",0,"u",std::string(8193,'x')).empty());
    int16_t samples[]={-1,0x1234};
    auto audio=SerializeAudio(48000,2,16,samples,2);
    CHECK(audio==std::vector<uint8_t>({12,16,0,0,0,0x80,0xbb,0,0,2,0,16,0,4,0,0,0,255,255,0x34,0x12}));
    CHECK(SerializeAudio(48000,2,16,nullptr,2).empty());
    if(argc==2) {
        const std::filesystem::path dir(argv[1]);
        std::filesystem::create_directories(dir);
        auto write=[&](const char* name,const std::vector<uint8_t>& bytes) {
            std::ofstream out(dir/name,std::ios::binary);
            out.write(reinterpret_cast<const char*>(bytes.data()),bytes.size());
            return bool(out);
        };
        CHECK(write("offer.bin",offer)); CHECK(write("candidate.bin",ice));
    }
    return 0;
}
