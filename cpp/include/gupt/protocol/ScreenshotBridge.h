#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace gupt::core::ipc {
constexpr uint32_t kBridgeMagic = 0x47555054; // "GUPT"
constexpr uint16_t kBridgeProtocolVersion = 1;
constexpr uint32_t kMaxBridgePayloadBytes = 16u * 1024u * 1024u; // 16 MB

enum class BridgeMessageType : uint16_t {
    Hello = 1,
    HealthCheck = 2,
    ScreenshotRequest = 3,
    ScreenshotResponse = 4,
    Error = 5,
    Shutdown = 6
};

#pragma pack(push, 1)
struct BridgeFrameHeader {
    uint32_t magic;
    uint16_t version;
    uint16_t messageType;
    uint32_t payloadSize;
};
#pragma pack(pop)

static_assert(sizeof(BridgeFrameHeader) == 12, "BridgeFrameHeader must be 12 bytes");

struct BridgeStatusSnapshot {
    bool sessionConnected = false;
    bool hasFrame = false;
    uint32_t frameWidth = 0;
    uint32_t frameHeight = 0;
    std::string transport = "disconnected"; // "lan", "relay", or "disconnected"
};

struct BridgeScreenshotRequest {
    std::string requestId;
    std::string format = "png"; // "png" or "jpeg"
    int quality = 90;
    std::string mode = "full";  // "full" (extensible for monitor/window/region)
};

struct BridgeScreenshotResult {
    bool ok = false;
    std::string errorCode;
    std::string errorMessage;
    std::string format;
    uint32_t width = 0;
    uint32_t height = 0;
    uint64_t timestampMs = 0;
    std::vector<uint8_t> imageBytes;
};

using StatusCallback = std::function<BridgeStatusSnapshot()>;
using ScreenshotCallback = std::function<BridgeScreenshotResult(const BridgeScreenshotRequest&)>;

// Encodes/decodes a framed bridge message with strict header & size validation.
std::vector<uint8_t> EncodeBridgeFrame(BridgeMessageType type, const std::vector<uint8_t>& payload);
bool ValidateBridgeHeader(const BridgeFrameHeader& hdr, std::string& outError);

// Encodes ScreenshotResponse payload: [uint32_t metaJsonLen][metaJson][raw image bytes]
std::vector<uint8_t> EncodeScreenshotResponsePayload(
    const std::string& requestId,
    const BridgeScreenshotResult& result);

// Minimal JSON string-field / integer-field extraction helpers for fixed bridge schemas.
bool ExtractJsonString(const std::string& json, const std::string& key, std::string& outValue);
bool ExtractJsonInt(const std::string& json, const std::string& key, int& outValue);
std::string EscapeJson(const std::string& input);

}
