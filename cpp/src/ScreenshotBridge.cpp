#include <gupt/protocol/ScreenshotBridge.h>
#include <gupt/protocol/RemoteDesktop.h>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <utility>
namespace gupt::core::ipc {
std::string EscapeJson(const std::string& input) {
    std::string out;
    out.reserve(input.size() + 8);
    for (unsigned char c : input) {
        switch (c) {
            case '\"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(c));
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out;
}

bool ExtractJsonString(const std::string& json, const std::string& key, std::string& outValue) {
    const std::string quotedKey = "\"" + key + "\"";
    size_t keyPos = json.find(quotedKey);
    if (keyPos == std::string::npos) return false;
    size_t colonPos = json.find(':', keyPos + quotedKey.size());
    if (colonPos == std::string::npos) return false;
    size_t pos = colonPos + 1;
    while (pos < json.size() && std::isspace(static_cast<unsigned char>(json[pos]))) ++pos;
    if (pos >= json.size() || json[pos] != '\"') return false;
    ++pos;
    std::string result;
    while (pos < json.size()) {
        char c = json[pos++];
        if (c == '\\' && pos < json.size()) {
            char next = json[pos++];
            switch (next) {
                case '\"': result += '\"'; break;
                case '\\': result += '\\'; break;
                case 'n': result += '\n'; break;
                case 'r': result += '\r'; break;
                case 't': result += '\t'; break;
                default: result += next; break;
            }
        } else if (c == '\"') {
            outValue = std::move(result);
            return true;
        } else {
            result += c;
        }
    }
    return false;
}

bool ExtractJsonInt(const std::string& json, const std::string& key, int& outValue) {
    const std::string quotedKey = "\"" + key + "\"";
    size_t keyPos = json.find(quotedKey);
    if (keyPos == std::string::npos) return false;
    size_t colonPos = json.find(':', keyPos + quotedKey.size());
    if (colonPos == std::string::npos) return false;
    size_t pos = colonPos + 1;
    while (pos < json.size() && std::isspace(static_cast<unsigned char>(json[pos]))) ++pos;
    if (pos >= json.size()) return false;
    bool negative = false;
    if (json[pos] == '-') {
        negative = true;
        ++pos;
    }
    if (pos >= json.size() || !std::isdigit(static_cast<unsigned char>(json[pos]))) return false;
    int val = 0;
    while (pos < json.size() && std::isdigit(static_cast<unsigned char>(json[pos]))) {
        const int digit = json[pos] - '0';
        if (val > (std::numeric_limits<int>::max() - digit) / 10) return false;
        val = val * 10 + digit;
        ++pos;
    }
    outValue = negative ? -val : val;
    return true;
}

std::vector<uint8_t> EncodeBridgeFrame(BridgeMessageType type, const std::vector<uint8_t>& payload) {
    if (payload.size() > kMaxBridgePayloadBytes) throw std::length_error("Bridge payload too large");
    std::vector<uint8_t> buffer(sizeof(BridgeFrameHeader) + payload.size());
    BridgeFrameHeader hdr{};
    hdr.magic = kBridgeMagic;
    hdr.version = kBridgeProtocolVersion;
    hdr.messageType = static_cast<uint16_t>(type);
    hdr.payloadSize = static_cast<uint32_t>(payload.size());
    gupt::shared::WriteU32LE(buffer.data(),hdr.magic);
    buffer[4]=uint8_t(hdr.version); buffer[5]=uint8_t(hdr.version>>8);
    buffer[6]=uint8_t(hdr.messageType); buffer[7]=uint8_t(hdr.messageType>>8);
    gupt::shared::WriteU32LE(buffer.data()+8,hdr.payloadSize);
    if (!payload.empty()) {
        std::memcpy(buffer.data() + sizeof(hdr), payload.data(), payload.size());
    }
    return buffer;
}

bool ValidateBridgeHeader(const BridgeFrameHeader& hdr, std::string& outError) {
    if (hdr.magic != kBridgeMagic) {
        outError = "Invalid bridge magic header";
        return false;
    }
    if (hdr.version != kBridgeProtocolVersion) {
        outError = "Unsupported bridge protocol version";
        return false;
    }
    if (hdr.payloadSize > kMaxBridgePayloadBytes) {
        outError = "Payload exceeds 16 MB limit";
        return false;
    }
    if (hdr.messageType < static_cast<uint16_t>(BridgeMessageType::Hello) ||
        hdr.messageType > static_cast<uint16_t>(BridgeMessageType::Shutdown)) {
        outError = "Unknown bridge message type";
        return false;
    }
    return true;
}

std::vector<uint8_t> EncodeScreenshotResponsePayload(
    const std::string& requestId,
    const BridgeScreenshotResult& result) {
    std::ostringstream oss;
    oss << "{\"request_id\":\"" << EscapeJson(requestId)
        << "\",\"format\":\"" << EscapeJson(result.format)
        << "\",\"width\":" << result.width
        << ",\"height\":" << result.height
        << ",\"timestamp_ms\":" << result.timestampMs
        << ",\"byte_size\":" << result.imageBytes.size() << "}";
    const std::string meta = oss.str();
    if (meta.size() > kMaxBridgePayloadBytes - 4 || result.imageBytes.size() > kMaxBridgePayloadBytes - 4 - meta.size()) throw std::length_error("Screenshot response too large");
    const uint32_t metaLen = static_cast<uint32_t>(meta.size());

    std::vector<uint8_t> payload(sizeof(uint32_t) + metaLen + result.imageBytes.size());
    gupt::shared::WriteU32LE(payload.data(),metaLen);
    std::memcpy(payload.data() + sizeof(uint32_t), meta.data(), metaLen);
    if (!result.imageBytes.empty()) {
        std::memcpy(payload.data() + sizeof(uint32_t) + metaLen, result.imageBytes.data(), result.imageBytes.size());
    }
    return payload;
}

}
