# Audio streaming protocol

Status: initial contract, version 1.

## Responsibility

The Windows and macOS apps own microphone access, device selection, capture permissions, audio encoding and capture lifecycle. Gupt AI receives encoded audio, performs speech-to-text, and passes the transcript into its orchestration workflow.

This protocol is transport-neutral at the conceptual level. The initial network transport is WebSocket.

## Connection

- Endpoint: `/audio/ws`
- Transport: WebSocket over the configured Gupt AI service connection.
- One WebSocket connection represents one active audio submission/session in the initial version.
- Audio is sent as binary WebSocket frames.
- Control messages are UTF-8 JSON text frames.

## Client -> server

### Audio frame

Send one or more binary frames containing consecutive chunks of a single encoded audio payload. Preserve byte order. Do not send JSON/base64 for the audio bytes.

The initial version buffers frames until the end control message. It is not yet a partial-transcription/low-latency streaming protocol.

### End-of-audio control message

Schema: `schemas/audio-end.schema.json`

Example:

    {
      "type": "audio.end",
      "protocol_version": 1,
      "session_id": "client-generated-unique-id",
      "content_type": "audio/webm"
    }

Supported content types must be negotiated/documented by the selected speech provider. The current AI adapter accepts `audio/wav`, `audio/x-wav`, `audio/webm`, `audio/mpeg`, `audio/mp4` and `audio/ogg`; provider-specific acceptance can be narrower.

The native Windows integration currently sends `audio/wav`: 16 kHz, mono, 16-bit PCM in a WAV container. The AI service transcribes the complete recording, then sends the transcript into the same LangGraph dispatch path used by `POST /orchestrate`. This v1 submission is batch-based; it does not emit partial transcripts while the user is speaking.

## Server -> client

Server responses are JSON text frames. Their envelope is defined in `schemas/audio-result.schema.json`.

A successful transcription and orchestration response includes:
- `type`: `audio.result`
- `protocol_version`: 1
- `session_id`: echoed from the client
- `transcript`: recognized text
- `intent`: classifier output
- `confidence`: classifier confidence from 0 to 1
- `route`: selected intent/route
- `status`: workflow result status
- `response`: user-facing result text

Errors include a stable `code` and a human-readable `message`. Clients should branch on `code`, not message text.

## Initial limitations

- Audio is buffered until `audio.end`; this version does not stream partial transcripts.
- No speech provider or codec is mandated by this contract.
- Cancellation, interruption, barge-in, duplex audio output, and reconnect/resume are future protocol work.
- Enforce payload-size and duration limits in the service implementation; publish the chosen limits before production use.

## Versioning rules

- Additive optional fields are generally backward-compatible.
- Renaming/removing fields, changing field types, changing event meaning, or changing binary framing requires a protocol version decision.
- Unknown optional fields should be ignored by clients.
- Never put credentials, API keys, or personal secrets in protocol messages.
