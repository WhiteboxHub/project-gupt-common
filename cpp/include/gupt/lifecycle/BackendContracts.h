#pragma once
#include <cstdint>
#include <string>
namespace gupt::core::lifecycle {
enum class BackendState {
    Stopped,
    Starting,
    ReadyManaged,
    ReadyExternal,
    Restarting,
    Failed,
};

struct BackendManagerConfig {
    uint16_t port = 8765;
    uint32_t startupTimeoutMs = 30000;
    uint32_t healthIntervalMs = 1500;
    uint32_t shutdownTimeoutMs = 3000;
    uint32_t maxRestarts = 5;
    std::string commandOverride;
    std::string workingDirOverride;
    std::string logFilePath;
};

inline constexpr wchar_t kHealthPath[] = L"/health";
inline constexpr wchar_t kShutdownPath[] = L"/api/system/shutdown";
inline constexpr wchar_t kShutdownHeader[] = L"X-Gupt-Shutdown-Token: ";
}
