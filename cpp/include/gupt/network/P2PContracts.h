#pragma once
#include <cstdint>
#include <string>
namespace gupt::core::network {
struct NatEndpoint {
    std::string localIp;
    uint16_t localPort=0;
    std::string publicIp;
    uint16_t publicPort=0;
    bool isDiscovered=false;
    std::string ToString() const { return publicIp+":"+std::to_string(publicPort)+" (LAN: "+localIp+":"+std::to_string(localPort)+")"; }
};
enum class P2PState { Idle, Discovering, Punching, Connected, Failed, Closed };
#pragma pack(push,1)
struct UdpPacketHeader { uint32_t magic; uint8_t packetType; uint32_t packetSeq; uint16_t fragIndex; uint16_t totalFrags; uint32_t totalSize; };
#pragma pack(pop)
static_assert(sizeof(UdpPacketHeader)==17);
}
