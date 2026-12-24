# mahi_dev and jatin_dev reconciliation
Source jatin_dev 04fae89be51c40baabd901562d0bf3c6a3433fba.
- Keep mahi_dev's screenshot IPC, capture/lifecycle contracts, portable bounded stream parser and existing AI audio/orchestration schemas.
- Adopt jatin_dev's additive types 10–21, audio framing, WebRTC codecs, P2P endpoint/header definitions, and authenticated relay session lifecycle. Preserve types 1–9 and byte layouts.
- Keep platform-specific Windows CNG, Winsock, WASAPI, DXGI, and macOS capture/input/UI adapters out of Common. No crypto implementation is copied or declared cross-platform.
- Adopt authenticated relay-v2 rather than old unauthenticated /relay or unsafe legacy signaling routes. The old browser viewer is not a Common service responsibility; its upstream implementation also sends binary before authentication and uses the wrong frame header size. It is intentionally not imported.
- Current mahi_dev app still uses /relay. Its WinHTTP adapter must implement /relay-v2, host secret registration, auth acknowledgement and host-consent/reconnect gating; old unauthenticated relay is intentionally rejected. LAN V1 framing remains compatible. Mac imported client already uses /relay-v2. Protocol schema coverage is not a claim of working native interop.
