# Gupt Common

Platform-neutral contracts and protocol specifications shared by Gupt Windows, Gupt macOS, and Gupt AI.

This repository is the source of truth for wire formats and cross-component interfaces. It must not contain platform-specific capture/input code, AI orchestration, intent classification, or specialist agent implementations.

## Repository boundaries

- Audio transport and session protocol: here.
- Shared JSON message schemas and event names: here.
- LangGraph, speech provider integrations, intent classifier, agent registry and agent implementations: `project-gupt-ai`.
- Device capture, audio device selection, UI, OS permissions and platform adapters: respective desktop app repositories.

## Structure

- `schemas/`: JSON Schema definitions for messages exchanged between components.
- `protocol/`: transport and lifecycle specifications.
- `docs/`: integration guidance and compatibility rules.

## Compatibility

Treat changes to required fields, message names, event semantics, or binary framing as protocol changes. Document compatibility and version implications before changing a published contract.

## Current audio flow

1. Desktop app captures microphone audio.
2. App opens the Gupt AI audio WebSocket.
3. App sends binary audio frames.
4. App sends an `audio.end` control message with the content type and session ID.
5. Gupt AI transcribes the audio and runs its LangGraph workflow.
6. Gupt AI sends a structured result event.

See `protocol/audio-streaming.md` and the schemas directory.

## Remote desktop and shared implementation
- `cpp/`: portable C++17 library (`gupt::common`) for existing V1 protocols, TCP stream parser and lifecycle/capture contracts.
- `services/signaling/`: independently deployable shared signaling/relay Node.js service.
- `protocol/`: specifications for remote desktop, screenshot bridge, signaling, lifecycle and capture, in addition to audio.

Build tests: `cmake -S . -B build -DGUPT_COMMON_BUILD_TESTS=ON`, `cmake --build build --config Release`, `ctest --test-dir build -C Release --output-on-failure`.

## Branch reconciliation
Common includes V1-compatible extended wire IDs 1–21, WebRTC C++ and JavaScript codecs, P2P transport contracts and authenticated relay-v2. See docs/branch-reconciliation.md for required desktop integration changes.
