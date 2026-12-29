# GUPT Common

GUPT Common is the platform-neutral contract, protocol, codec and shared signaling repository for the GUPT ecosystem. It is the **source of truth for cross-component wire formats** used by the Windows desktop app, macOS desktop app and AI service.

This repository should define *how components communicate*, not implement platform-specific screen capture, input injection, microphone permissions, UI, or AI agent behavior.

## 1. Place in the GUPT architecture

| Repository | Responsibility |
|---|---|
| `project-gupt-windows-app` | Windows host/viewer, screen capture, input injection, Windows lifecycle and native networking adapters |
| `project-gupt-mac` | Tauri desktop shell, macOS integration, host/viewer experience |
| `project-gupt-ai` | FastAPI, LangGraph, LLM/STT adapters, question routing and interview session context |
| **`project-gupt-common`** | Shared binary protocol, JavaScript/C++ codecs, JSON schemas, protocol specifications, C++ contracts and signaling/relay service |

## 2. Architecture overview

```mermaid
flowchart TB
    subgraph Clients[Platform applications]
      WIN[Windows C++ application]
      MAC[macOS Tauri application]
    end
    subgraph Common[GUPT Common]
      CPP[C++17 protocol and contracts]
      JS[JavaScript wire codec]
      SCHEMA[JSON schemas]
      SPECS[Protocol specifications]
      RELAY[Node.js signaling / relay-v2]
    end
    AI[Gupt AI FastAPI service]
    WIN --> CPP
    MAC --> JS
    WIN -. shared contracts .-> SPECS
    MAC -. shared contracts .-> SPECS
    AI -. audio API contract .-> SCHEMA
    WIN <-->|authenticated relay / binary messages| RELAY
    MAC <-->|authenticated relay / binary messages| RELAY
```

Common has two related but separate communication domains:

1. **Remote desktop:** session registration and relay signaling plus framed binary messages for connection control, frames, input, clipboard, audio, monitor selection, encryption envelopes and WebRTC negotiation.
2. **AI audio:** a versioned WebSocket submission contract that allows a desktop app to send encoded microphone audio to the AI service and receive a transcription/orchestration result.

The AI service implementation lives in `project-gupt-ai`; Common documents and versions the contract.

## 3. Repository structure

```text
project-gupt-common/
├── cpp/
│   ├── include/gupt/
│   │   ├── capture/       # Shared frame/capture contracts
│   │   ├── lifecycle/     # Backend lifecycle contracts
│   │   ├── network/       # Message-stream and P2P interfaces
│   │   └── protocol/      # RemoteDesktop and screenshot bridge contracts
│   └── src/               # Portable C++ implementations
├── js/
│   └── remote-desktop.mjs # JavaScript binary codec and message helpers
├── protocol/              # Normative protocol and lifecycle documents
├── schemas/               # JSON Schema for AI audio and orchestration messages
├── services/
│   └── signaling/         # Node.js authenticated signaling/relay service
├── docs/                  # Repository boundaries and reconciliation guidance
├── tests/                 # C++ and JavaScript codec/fixture tests
└── CMakeLists.txt
```

## 4. Binary remote-desktop protocol

### Message framing

The current shared codec uses a 5-byte message header:

| Field | Size | Meaning |
|---|---:|---|
| Message type | 1 byte | Numeric message identifier |
| Payload size | 4 bytes | Unsigned little-endian payload length |
| Payload | Variable | Message-specific bytes |

The parser must support partial TCP reads: a header or payload may arrive across multiple socket reads. The C++ `gupt::shared::MessageStream` handles incremental stream framing, while `RemoteDesktop.h` defines message identifiers, payload layouts and serialization helpers. The JavaScript implementation in `js/remote-desktop.mjs` provides corresponding encode/decode helpers.

The protocol currently defines these message identifiers:

| ID | Message | Purpose |
|---:|---|---|
| 1 | ConnectRequest | Request to join a remote session |
| 2 | ConnectResponse | Accept/reject connection |
| 3 | FrameData | Encoded desktop frame and frame metadata |
| 4 | MouseEvent | Normalized pointer/button/wheel input |
| 5 | KeyboardEvent | Virtual-key input |
| 6 | Heartbeat | Connection liveness |
| 7 | Disconnect | Session disconnect |
| 8 | ClipboardText | UTF-8 clipboard text |
| 9 | ClipboardImage | Binary clipboard image data |
| 10 | RefreshRequest | Request a full refresh/keyframe |
| 11 | FrameAck | Frame acknowledgement and pacing |
| 12 | AudioData | PCM audio payload |
| 13 | P2PCandidate | NAT endpoint candidate information |
| 14 | SwitchMonitor | Select host monitor |
| 15 | SecureDesktopNotification | Secure desktop/UAC state notification |
| 16 | KeyExchange | Ephemeral public-key exchange |
| 17 | EncryptedPayload | Authenticated encrypted payload wrapper |
| 18 | MonitorInfo | Active monitor and display count |
| 19 | WebRtcOffer | WebRTC SDP offer |
| 20 | WebRtcAnswer | WebRTC SDP answer |
| 21 | WebRtcCandidate | WebRTC ICE candidate |

The current C++ header includes packed legacy payload structures and compile-time size assertions. The JavaScript codec uses explicit little-endian DataView operations for its encoded fields. Treat every change to a message ID, field width, byte order, framing rule or interpretation as a protocol change.

### C++ contracts

- `capture/FrameContracts.h`: shared capture/frame metadata abstractions.
- `lifecycle/BackendContracts.h`: lifecycle states and backend manager configuration/contracts.
- `network/MessageStream.h`: incremental parsing of length-prefixed messages from a byte stream.
- `network/P2PContracts.h`: NAT endpoint and P2P transport state contracts.
- `protocol/RemoteDesktop.h`: message IDs, legacy payload structures, framing and serialization helpers.
- `protocol/ScreenshotBridge.h` and `cpp/src/ScreenshotBridge.cpp`: local screenshot bridge request/response structures and codec helpers.

### JavaScript codec

`js/remote-desktop.mjs` mirrors the cross-platform message identifiers and exposes functions for:
- Generic message encoding and decoding.
- Connection request/response encoding.
- Frame metadata decoding and frame acknowledgements.
- Mouse, keyboard and clipboard text messages.
- WebRTC SDP offer/answer and ICE candidate messages.

The macOS frontend imports this codec through `apps/gupt-desktop/src/protocol.js` in its local multi-repository workspace. The C++ and JavaScript implementations should be tested against the same byte fixtures to prevent cross-language drift.

## 5. Signaling and relay service

The canonical Node.js service is in `services/signaling/`. It is separate from the desktop clients and can be deployed independently.

### HTTP lifecycle

- `GET /` or `GET /health`: health/version response.
- `GET /register`: creates a short session ID and a high-entropy host secret.
- `GET /join?id=...`: validates a non-expired session and returns host connection information.

### WebSocket relay endpoints

The service supports both generations of desktop clients:

- **Legacy Windows v1.2:** `/relay?role=host|client&session=...`. This preserves the deployed Windows `main` branch contract and does not require a WebSocket authentication message.
- **Authenticated v2:** `/relay-v2?role=host|client&session=...`. The host sends a JSON `relay_auth` message containing its registered `hostSecret`; the client sends its role and session ID. Both wait for `relay_auth_ok` before sending binary messages.

Both routes share one session registry and the same host/client slots. This allows a Windows legacy peer and a Mac v2 peer to exchange the existing binary desktop protocol. The original `register_host`, `join_session`, and `signal` WebSocket messages are also retained on the default WebSocket path for older signaling clients.

The legacy `/relay` route is unauthenticated at the relay layer and exists only for backward compatibility. It is enabled by default; set `GUPT_ENABLE_LEGACY_RELAY=0` after all deployed Windows clients are upgraded. Keep host approval and remote-input consent enforced by the desktop application.

After admission, binary messages are forwarded unchanged. The relay does not decode encrypted application payloads and does not itself grant end-user consent. The desktop host must independently gate screen capture, input injection and clipboard access until the user approves. Both relay paths retire the peer pair on disconnect so a replacement cannot inherit previous approval.

### Service protections in the current implementation

- Host secret validation and constant-time secret comparison on v2.
- Authentication timeout and failed-host-authentication lockout on v2.
- Per-IP registration/failure counters (proxy IP handling is opt-in).
- Session idle and absolute expiration shared by both relay routes.
- One active host and one active client socket per session across both routes.
- Heartbeat/ping cleanup and peer-disconnect notification.
- WebSocket message and relay-buffer limits.
- Video-frame backpressure handling without guessing at encrypted payload contents.

The service should be run behind TLS. Set `GUPT_TRUST_PROXY=1` only when a trusted reverse proxy prevents direct access and overwrites the forwarded client-IP header. Review the security notes in `protocol/signaling.md` before deployment. The legacy route intentionally has weaker relay admission; keep it time-bounded. Distributed rate limiting and production identity integration also require further review.

### Run locally

```sh
cd services/signaling
npm ci
npm test
npm start
```

Health check: `http://127.0.0.1:8080/health`.

## 6. AI audio protocol

The initial audio contract is version 1 and is documented in `protocol/audio-streaming.md`.

1. The desktop application obtains microphone permission and captures/encodes audio.
2. It connects to the AI service WebSocket endpoint `/audio/ws`.
3. It sends ordered binary audio frames.
4. It sends a JSON text control frame with `type: audio.end`, `protocol_version: 1`, `session_id`, and `content_type`.
5. The AI service transcribes the complete payload and invokes its interview workflow.
6. The service returns an `audio.result` event with transcript, intent, confidence, route, status and response, or a stable error code.

This version buffers the full audio submission; it is not partial transcription or duplex streaming. The service enforces implementation limits. Codec support depends on the configured transcription provider.

## 7. Build and test

### C++ library and protocol tests

Requirements: CMake 3.20+, a C++17 compiler, and Node.js for the JavaScript fixture test.

```sh
cmake -S . -B build -DGUPT_COMMON_BUILD_TESTS=ON
cmake --build build --config Release
ctest --test-dir build -C Release --output-on-failure
```

The CMake tests build the C++ protocol test executable and, when Node.js is available, run the JavaScript codec test against the generated fixtures.

### Signaling tests

The signaling service includes a Node test harness. Run the service-specific tests using the package scripts or Node test entry points present in `services/signaling/`; add integration tests for authentication, duplicate roles, expiry, backpressure, peer disconnect and host-consent reset when changing relay behavior.

## 8. Versioning and change policy

- Keep this repository platform-neutral. Put OS-specific implementations in the relevant desktop repository.
- Keep AI prompts, LLM providers, agent graphs and STT provider code in `project-gupt-ai`.
- Prefer additive optional fields for compatible schema evolution.
- Breaking field, framing, event or semantic changes require an explicit version/compatibility decision.
- Update C++, JavaScript, JSON schemas, protocol documents and cross-language fixtures together.
- Never commit real host secrets, API keys, access tokens, certificates or private keys.
- A desktop integration is not complete until both ends pass shared fixture tests and an end-to-end interoperability test.

## 9. Known integration work

The signaling server now preserves the deployed Windows v1.2 contract while retaining the authenticated v2 route. The local service tests cover Windows-to-Windows legacy relay and both mixed-version directions. Remaining integration work:
1. Run end-to-end Windows `main` and Mac v2 host/viewer sessions against the same deployed service.
2. Confirm host approval, input gating, clipboard consent and peer replacement behavior on real Windows and Mac devices.
3. Upgrade remaining Windows clients to v2, then disable the unauthenticated `/relay` route with `GUPT_ENABLE_LEGACY_RELAY=0`.
4. Add shared binary fixtures for every message implemented by C++ and JavaScript.
5. Add cross-platform Windows-host/macOS-viewer and macOS-host/Windows-viewer release tests.
6. Reconcile audio v1 schemas and the AI endpoint before enabling microphone-to-AI integration in both desktop clients.


## 10. Development update — 23 December 2026

This section records the Common repository deployment-workflow change committed to `mahi_dev_gupt` and the signaling integration status shared by all GUPT repositories.

### Signaling deployment workflow

Commit: `d5a3b6c` — `fix: align desktop clients with deployable signaling config`

- The `Deploy Signaling Server` GitHub Actions workflow can now be triggered by eligible pushes to either `main` or `mahi_dev_gupt`, when files under `services/signaling/**` or the deployment workflow itself change. Manual `workflow_dispatch` remains available.
- Removed `GUPT_TRUST_PROXY=1` from the Cloud Run deployment environment. The service therefore does not automatically trust forwarded client-IP headers supplied through an arbitrary path. Proxy trust should only be enabled when the deployment topology guarantees that a trusted proxy overwrites those headers.
- The workflow continues to deploy the signaling service to Cloud Run with its configured resource and concurrency settings and then runs its deployment verification step.

### Desktop signaling configuration alignment

- The Windows launcher now supports `GUPT_SIGNALING_HOST` and `GUPT_SIGNALING_PORT` to select the signaling endpoint at startup.
- The Mac application now supports `VITE_GUPT_SIGNALING_URL` to configure the HTTP registration/join origin and corresponding WebSocket relay URL. Its CI and release workflows pass the GitHub repository variable into the frontend/Tauri build.
- The Mac workflows check out this Common repository at `mahi_dev_gupt` and expose it at the sibling path expected by the frontend's shared codec import. This keeps the Mac build tied to the intended shared protocol source.

### Deployment prerequisites and operational limits

The deployment workflow requires the repository's Google Cloud Workload Identity Federation provider and service-account secrets, plus the Google Cloud project variable (and optionally a region variable). The identity provider and service-account permissions must allow this repository and the `mahi_dev_gupt` branch to deploy. GitHub environment protection rules must also permit the branch if the workflow uses a protected production environment.

The current signaling implementation keeps session state in process memory and the deployment is constrained to a single Cloud Run instance to reduce cross-instance session inconsistency. Sessions can still be lost during process restart or revision replacement. Durable shared session storage, distributed rate limiting and production identity integration remain future work.

### Critical protocol compatibility warning

The Common server now supports authenticated `/relay-v2` and the deployed Windows v1.2 `/relay` route through shared session slots, including mixed Windows/Mac pairings. The legacy route is unauthenticated and intentionally retained as a migration bridge; it is enabled by default and can be disabled with `GUPT_ENABLE_LEGACY_RELAY=0` after installed Windows clients are upgraded. Do not treat a successful deployment as proof of cross-platform compatibility: run actual Windows-host/Mac-viewer and Mac-host/Windows-viewer sessions and verify approval, disconnect and reconnect behavior.

### Validation status

The Common signaling unit/integration test suite has passed in the previously recorded local validation. The workflow change itself only changes deployment triggers and proxy trust configuration; it does not establish that a new Cloud Run revision has deployed. Verify the live `/health` version and exercise old and new clients against the target service before release.

## 11. Architecture review and expanded test coverage

Common remains the source of truth for cross-platform contracts, schemas and codecs. The C++/JavaScript fixture tests help protect wire compatibility. The signaling service is currently implemented in one server module; if it grows, extract session registry, rate limiting and relay handling behind small internal modules without changing the public protocol. The in-memory session registry and single-instance deployment are still operational constraints.

The signaling suite now additionally verifies HTTP method/path rejection, invalid join identifiers, invalid roles and duplicate host admission. It retains coverage for registration, host/client authentication, pre-auth rejection, binary forwarding, peer disconnect, expiry and failed-authentication lockout. The C++ and JavaScript protocol fixture tests remain part of the Common CMake/CTest workflow.

The complete four-repository architecture and coverage assessment is in [Architecture quality review and test strategy](architecture-quality-review.md).
