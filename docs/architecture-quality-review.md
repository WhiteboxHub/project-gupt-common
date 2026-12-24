# GUPT architecture quality review and test strategy

**Review branch:** `mahi_dev_gupt`  
**Review date:** 23 December 2026  
**Scope:** `project-gupt-windows-app`, `project-gupt-ai`, `project-gupt-common`, `project-gupt-mac`

This is a source-level architecture and test-inventory review. It is not a certification that the full four-repository application is production-ready. Build and hardware-dependent validation are listed separately from tests that ran successfully.

## Executive assessment

| Principle | Assessment | Reason |
|---|---|---|
| Separation of concerns | Partially strong | Repository boundaries are sensible and several internal layers are separated, but the Windows launcher and Mac frontend still contain broad orchestration responsibilities. |
| KISS | Generally followed at repository level; mixed within desktop entry points | Four repositories map to distinct product responsibilities. Some implementation paths and fallback/transport logic are more complex than necessary and need clearer state boundaries. |
| Modularity | Good foundations, incomplete execution | Windows Core folders, AI packages, Common contracts/codecs and Mac Rust core provide useful module boundaries. Large entry-point files still limit maintainability and independent testing. |
| Test coverage | Improved, not complete | Unit and integration coverage exists across all repositories. Native hardware, cross-platform runtime, deployment, failure/recovery and security tests remain incomplete. |

**Overall:** The four-repository architecture is a reasonable separation of product responsibilities. It is not yet consistently modular inside the desktop applications. Avoid a risky large-scale refactor while protocol compatibility and end-to-end integration are still being stabilized.

## 1. Repository-by-repository architecture review

### Windows — `project-gupt-windows-app`

**Good boundaries**
- `Core/Capture`, `Core/Input`, `Core/IPC`, `Core/Lifecycle` and `Core/Network` separate major platform capabilities.
- `Shared/Protocol.h` delegates wire contracts to Common instead of maintaining a second protocol definition.
- The backend process manager and named-pipe screenshot bridge are separate modules with their own test harnesses.
- The unified `Gupt.exe` is a clear product entry point.

**Concerns**
- `Launcher/main.cpp` remains large (approximately 61 KB) and still combines host/client session composition with the viewer's Win32 message handling. The launcher selection window, common drawing helper, signaling HTTP registration and WIC frame decoding have now been moved into focused modules. Host/client lifecycle extraction remains the largest separation-of-concerns task.
- Legacy `HostAgent` and `ClientViewer` targets duplicate some application composition and can create two paths to maintain.
- STUN, UDP P2P and crypto adapters are compiled in a separate library, but their normal-launcher runtime activation is not proven.
- Backend lifecycle integration tests depend on a legacy `desktop.main` AI backend discovery path and are not suitable for default CI without an explicit fixture/environment.

**Recommended modularization (incremental)**
1. Extract signaling registration and relay connection into a `SignalingClient` module.
2. Extract host/client lifecycle and consent transitions into a `SessionController`.
3. Keep transport implementations behind one small interface and a single explicit transport-selection policy.
4. Keep UI rendering and Win32 message handling in the launcher; move business/session behavior out.
5. Retire legacy executables only after their supported use cases are confirmed and equivalent tests exist.

Do not activate a transport merely because it compiles. Add a negotiated state machine and end-to-end tests first.

### AI — `project-gupt-ai`

**Good boundaries**
- FastAPI routes are in `api.py`; service orchestration is in `service.py`.
- Agent implementations, graph routing, intent extraction, LLM adapters, speech adapters, memory and prompts are separated into packages.
- Provider calls are replaceable with fakes, making deterministic unit tests practical.
- Session context is bounded and the store has in-memory and SQLite implementations.

**Concerns**
- `api.py` owns module-level service/provider instances and HTTP/WebSocket transport logic. This is workable for the current small service but makes lifecycle and dependency isolation more difficult.
- The memory store uses process-local state by default. SQLite persistence is optional and is not a distributed multi-instance store.
- Authentication is optional when `GUPT_SERVICE_TOKEN` is unset. This must not be treated as internet-facing protection.
- Provider timeout, retry, cancellation and concurrency behavior need more tests before production scale.

**Recommended modularization**
1. Keep API route handlers thin and move audio submission validation/assembly into a dedicated audio service.
2. Introduce explicit application dependency construction for service and speech providers, while retaining simple defaults.
3. Keep prompts and provider interfaces independent of FastAPI.
4. Add contract tests against Common JSON schemas and the exact desktop client payloads.

### Common — `project-gupt-common`

**Good boundaries**
- Common is the source of truth for protocol contracts, JSON schemas, protocol documents and C++/JavaScript codecs.
- Signaling is a separately deployable service.
- Cross-language fixture tests help detect C++/JavaScript wire-format drift.
- The signaling service has explicit authentication, session expiry, role ownership, payload limits and peer-disconnect handling.

**Concerns**
- `services/signaling/server.js` currently contains HTTP registration, in-memory session storage, WebSocket authentication, relay forwarding, rate limiting and cleanup in one service file.
- Session state is in memory and Cloud Run is constrained to one instance. Restart/revision replacement loses active sessions.
- The client joins using a session locator rather than a strong user identity. Production identity and authorization remain separate work.
- Current relay-v2 rejects legacy `/relay` clients. A deployment without a compatibility/migration plan can break older installed Windows applications.

**Recommended modularization**
1. Extract session registry/expiry and rate-limit logic into small internal modules while keeping the public server interface stable.
2. Keep relay authentication and forwarding behavior covered by integration tests.
3. Add durable shared session state before scaling beyond one instance.
4. Keep schema/version changes additive where possible and publish explicit migration notes for breaking changes.

### Mac — `project-gupt-mac`

**Good boundaries**
- Tauri provides a clear native shell boundary.
- Rust `gupt-core` separates platform-neutral session types/engine from platform backend traits.
- Frontend protocol code imports the Common JavaScript codec rather than reimplementing wire formats.
- The test directory has distinct lifecycle, relay, WebRTC and cross-platform suites.

**Concerns**
- `apps/gupt-desktop/src/main.js` is a large file (approximately 61 KB) that combines UI behavior, session orchestration, WebRTC, relay, frame delivery and input/clipboard handling.
- `src-tauri/src/main.rs` contains many native commands and platform-specific operations in one module.
- The macOS capture backend is still a scaffold; capability flags must not be interpreted as proof of working ScreenCaptureKit capture.
- Rust engine state currently models host/viewer states but does not itself own the full network peer lifecycle or consent model.

**Recommended modularization**
1. Split frontend code into session controller, signaling/relay, WebRTC, frame pipeline, input/clipboard and UI modules.
2. Split Tauri commands into focused Rust modules (diagnostics, clipboard, input and platform capabilities).
3. Implement and test ScreenCaptureKit capture and permission handling on real macOS hardware.
4. Keep the Rust core independent of Tauri and browser APIs.

## 2. Test coverage added or enabled in this review

### Windows

- Registered the Stage 4 IPC/screenshot test executable with CTest, so it is now executed by the Windows CI test step rather than only compiled.\n- Moved WIC frame-tile decoding into `RemoteFrameDecoder` and added a dedicated CTest executable for short, oversized-dimension and missing-payload validation.
- Added a CTest integration entry that launches the Common signaling server and runs the native WinHTTP relay-v2 test executable against it.
- Added Node.js and Python setup plus Common signaling dependency installation to Windows CI for the relay integration test.
- Disabled the `NDEBUG` assertion removal for the assertion-based Windows test executables in MSVC builds, so Release CI actually evaluates their assertions.
- The Phase 3 lifecycle suite still builds but is not part of default CTest: it launches the legacy `desktop.main` backend and needs a deliberate test fixture or migration to the current AI service.
- `GuptBridgeHarness` is a manual cross-process harness, not a self-contained CTest case.

### AI

Added API boundary tests for:
- Health response contract.
- Session create, orchestrate and delete lifecycle.
- Empty text, malformed session ID and oversized session profile validation.
- HTTP authentication success/failure.
- WebSocket authentication rejection.
- Malformed audio JSON and invalid protocol version.
- Empty audio and subsequent valid submission on the same socket.
- Transcription provider exception redaction.
- Oversized transcript rejection.

Added memory tests for:
- Defensive copy isolation.
- Least-recently-used capacity eviction.
- TTL expiry.
- Idempotent deletion.
- SQLite persistence, capacity and deletion.
- Invalid context budgets.

### Common

Extended signaling tests for:
- Unsupported HTTP method and unknown path.
- Invalid/expired join identifiers.
- Invalid WebSocket role.
- Duplicate host admission in addition to duplicate client protection.
- Existing registration, relay authentication, pre-auth rejection, binary forwarding, disconnect, expiry and failed-authentication lockout cases remain covered.

### Mac

- Added the Common codec integration test to the default npm test command. It was present but previously not part of the default test script.
- Extracted WebRTC state/lifecycle, clipboard synchronization, diagnostic batching, native Tauri invocation and pure utilities into `webrtc.js`, `clipboard.js`, `diagnostics.js`, `nativeBridge.js` and `utils.js`.
- Split Tauri commands into `input.rs`, `clipboard.rs` and `diagnostics.rs`, leaving `main.rs` as the application composition root.
- Added a dedicated macOS CI step to run `cargo test --manifest-path apps/gupt-desktop/src-tauri/Cargo.toml`, so tests in the Tauri command crate are not silently skipped by the root workspace test command.
- Added `test_app_modules.js` to validate the extracted module contracts.
- Expanded Rust core engine tests for invalid session IDs, capture startup failure, operations outside hosting state, input forwarding while hosting, and stop-state cleanup.
- Existing JavaScript lifecycle, relay, WebRTC control/signaling and cross-platform protocol tests remain in the default suite.

## 3. Test execution and evidence

| Repository | Local result in this review | Important limitation |
|---|---|---|
| AI | **32 passed** using Python 3.12 | Two upstream deprecation warnings; no real LLM/STT provider test was run. |
| Common | Signaling test script passed | CMake/C++ protocol tests could not be run locally because CMake is unavailable. |
| Mac | Seven Node test scripts passed; Vite production build passed | Cargo/Rust/Tauri build could not be run locally because Rust/Cargo is unavailable. |
| Windows | CTest registration and CI workflow updated, including the new frame-decoder validation target | Native CMake/MSVC tests could not be run locally because CMake/MSVC is unavailable. GitHub CI must confirm the launcher refactor and all registered tests compile and pass. |

The local AI Python 3.10 environment has incompatible installed FastAPI/Starlette versions. The test suite was therefore run with Python 3.12, matching the repository's declared runtime and CI configuration.

## 4. Coverage that still needs implementation or real-device validation

The test suite is not exhaustive. The following are release-critical gaps:

- Windows screen capture across multiple monitors, display scaling, display changes and capture permission/failure conditions.
- Windows input coordinate mapping, key mapping, focus changes and host-consent enforcement through all transport paths.
- Windows process manager behavior for missing Python/runtime, corrupt package, port collision, hung child, restart exhaustion and shutdown timeout.
- Full Windows relay fallback and real Windows-to-Mac / Mac-to-Windows sessions.
- STUN and UDP NAT traversal across symmetric NAT/firewall combinations, packet loss, reorder, fragmentation and MTU boundaries.
- Crypto identity binding, key confirmation, nonce uniqueness, replay resistance and downgrade protection. Current crypto adapter compilation is not proof of secure runtime encryption.
- AI provider timeouts, rate limits, malformed provider responses, retry budgets, cancellation, concurrent sessions and load behavior.
- AI session authorization/ownership, token rotation, persistence recovery and cross-process session behavior.
- Common service registration abuse, rate-limit boundary behavior, WebSocket max-payload/backpressure, heartbeat timeout, restart recovery and multi-instance consistency.
- Legacy Windows `/relay` migration tests before any production deployment that rejects the old route.
- Mac ScreenCaptureKit capture, multi-display selection, Screen Recording and Accessibility permission grant/deny/retry flows, native input and clipboard on real hardware.
- macOS signing/notarization and a real packaged DMG launch/update/uninstall test.
- End-to-end AI audio capture from the actual desktop microphone and validation of latency, interruption, device switching and audio format compatibility.

## 5. Engineering rules for future changes

1. One module should have one primary reason to change.
2. Keep UI, transport, protocol, session policy and provider logic separate.
3. Depend on small interfaces at OS, network and model-provider boundaries.
4. Do not create abstractions for a single trivial operation unless they isolate a real external dependency or testing seam.
5. Avoid duplicate protocol definitions; Common owns cross-platform contracts.
6. Test both success and failure paths, especially authentication, consent, cleanup and resource limits.
7. Keep unit tests deterministic with fake providers/backends; use integration tests for sockets, processes and OS behavior.
8. Never count a test target as coverage until CI actually executes it and reports the result.
9. Pin cross-repository dependencies to compatible commits/releases rather than assuming all branches move together.
10. Treat a passing unit/CI suite as necessary, not sufficient, for real cross-platform release readiness.

## 6. Recommended order of work

1. Get the new Windows CTest/relay tests green on GitHub Actions.
2. Confirm Common C++/JS protocol tests and Mac Rust core tests in CI.
3. Resolve relay-v2 compatibility and deployment migration for older Windows clients.
4. Complete a real Windows-to-Mac and Mac-to-Windows session test.
5. Validate the AI API/audio contract from both desktop applications.
6. Refactor the largest desktop entry points in small, test-backed changes.
7. Add hardware, security and load test stages before release packaging.

