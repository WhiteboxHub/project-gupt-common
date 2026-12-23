# Remote desktop wire protocol (V1 compatible + extended)
The TCP stream consists of a 5-byte header: uint8 type followed by uint32 little-endian payload length. Max total message size 150,000,000 bytes. TCP may split or combine messages; keep incomplete bytes until the next read. Relay transports the same binary messages. Existing keepalive sentinels (zero-filled 5-byte header on TCP, single zero byte on relay) are preserved.
Base types: 1 ConnectRequest, 2 ConnectResponse, 3 FrameData, 4 MouseEvent, 5 KeyboardEvent, 6 Heartbeat, 7 Disconnect, 8 ClipboardText, 9 ClipboardImage.
All fixed payloads use packed little-endian fields and one-byte booleans (0 or 1). Strings in fixed arrays are NUL-padded; variable text is UTF-8.
- ConnectRequest: sessionId[32], authenticationToken[64] (96 bytes).
- ConnectResponse: bool accepted, reason[128] (129 bytes).
- FrameData: eight uint32 fields (frameNumber, totalWidth, totalHeight, updateWidth, updateHeight, targetX, targetY, bpp), bool isDelta, uint64 timestampMs (41 bytes), then encoded bytes (currently JPEG).
- MouseEvent: two IEEE754 float32 normalized coordinates, uint8 buttonId, bool isDown, int32 wheelDelta (14 bytes).
- KeyboardEvent: uint16 Windows virtualKey, bool isDown (3 bytes).
- ClipboardText: UTF-8 bytes; ClipboardImage: legacy DIB bytes.
V1 is retained to avoid breaking clients. macOS must translate native key/input and clipboard formats at its adapter boundary; a future version can define platform-neutral key IDs and encoded image formats. Do not silently change the V1 layout. C++ header includes legacy packed payload serializers guarded to little-endian hosts; other languages encode fields explicitly.

## Extended types (jatin_dev)
No existing numeric identifiers or fixed layouts change. 10 RefreshRequest (one-byte request), 11 FrameAck (uint32 frameNumber), 12 AudioData (uint32 sampleRate, uint16 channels, uint16 bitsPerSample, uint32 dataSize, PCM bytes; 12-byte header), 13 P2PCandidate (64-byte public IP, uint16 port, 64-byte local IP, uint16 port), 14 SwitchMonitor (uint32 index), 15 SecureDesktopNotification (one-byte bool), 16 KeyExchange (uint8 length + 96 bytes), 17 EncryptedPayload (opaque envelope, 12-byte nonce + 16-byte tag + ciphertext), 18 MonitorInfo (two uint32 values: active index then count), 19 WebRtcOffer and 20 WebRtcAnswer (32-byte session, 16-byte role, uint32 UTF-8 SDP length + bytes, max 64 KiB), 21 WebRtcCandidate (32-byte session, 16-byte role, 32-byte mid, int32 line index, 32-byte ufrag, uint32 UTF-8 candidate length + bytes, max 8 KiB).
Use little-endian values and bounded ASCII fixed fields. WebRTC length fields must match the payload exactly. Types 10–21 are optional capabilities, not evidence older clients implement them. The shared C++ stream parser keeps the mahi_dev 150 MB ceiling; authenticated WebSocket relay independently caps messages at 16 MiB. JS codec in js/remote-desktop.mjs is imported from jatin_dev and uses the same identifiers. Remote playback audio here is distinct from microphone-to-AI audio contracts.
Native STUN/UDP/CNG implementations remain Windows adapters; Common owns portable endpoint, UDP packet and wire definitions only.
