#pragma once
#include <cstdint>
#include <vector>
#include <gupt/protocol/ScreenshotBridge.h>
namespace gupt::core::capture {
struct CopiedRemoteFrame {
    bool connected = false;
    bool usingRelay = false;
    uint32_t width = 0;
    uint32_t height = 0;
    std::vector<uint8_t> bgraPixels;
};

}
