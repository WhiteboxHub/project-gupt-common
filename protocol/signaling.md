# Shared signaling and relay protocols

The Common signaling service supports the deployed Windows v1.2 contract and the authenticated v2 contract. Both use one HTTP session registry and shared relay host/client slots, so a Windows client using `/relay` can communicate with a Mac client using `/relay-v2`.

## HTTP lifecycle

- `GET /` or `GET /health`: returns health, server version, and supported relay route status.
- `GET /register`: creates an eight-character lowercase hexadecimal session ID and a 256-bit host secret. Returns `sessionId`, `hostSecret`, and `expiresInMs`. The deployed Windows v1.2 client reads only `sessionId`; the extra fields do not break its response parsing.
- `GET /join?id=SESSION`: validates a non-expired session and returns `hostIp`, preserving the deployed Windows response shape.

Never log or persist `hostSecret` in public files.

## Legacy Windows v1.2 relay

Connect to `/relay?role=host|client&session=SESSION`. No authentication message is required. After the WebSocket opens, peers exchange the existing binary desktop messages directly. When a legacy client joins, the host receives the original `client_relay_connected` text notification.

This endpoint exists strictly for backwards compatibility with the deployed `project-gupt-windows-app` `main` branch. It is unauthenticated at the relay layer: anyone who obtains a valid session ID may attempt to occupy the client slot. Keep host-side approval and remote-input gating enabled. Disable this route using `GUPT_ENABLE_LEGACY_RELAY=0` after legacy clients are upgraded.

## Authenticated relay v2

Connect to `/relay-v2?role=host|client&session=SESSION`. Before binary relay traffic is accepted, the socket must send UTF-8 JSON:

- Host: `{ "type": "relay_auth", "role": "host", "sessionId": "SESSION", "hostSecret": "..." }`
- Client: `{ "type": "relay_auth", "role": "client", "sessionId": "SESSION" }`

The service replies with `relay_auth_ok` only after successful admission. Host secrets are compared in constant time. The client is admitted using the session ID; client admission alone is not proof of user identity.

## Cross-version relay behavior

Both paths share the same session's host and client slots. Therefore these combinations are supported at the transport level:

- Windows legacy host `/relay` with Mac v2 client `/relay-v2`.
- Mac v2 host `/relay-v2` with Windows legacy client `/relay`.
- Legacy Windows host and client using `/relay`.
- V2 host and client using `/relay-v2`.

Binary application messages are forwarded without decoding. The relay does not itself grant end-user consent. Desktop hosts must independently gate screen capture, remote input, and clipboard access until the user approves the connection. A peer disconnect retires both relay slots so a replacement peer cannot inherit previous approval.

## Original signaling WebSocket protocol

For older clients that use the original signaling handshake, the default WebSocket path still accepts `register_host`, `join_session`, and `signal` JSON messages. It returns `host_registered`, `session_joined`, `client_connected`, and `peer_disconnected` messages as in the deployed Windows server. This signaling map is separate from the HTTP-registered relay sessions.

## Service protections and operations

- Eight-character session IDs, high-entropy host secrets for v2, and constant-time secret comparison.
- Authentication timeout and failed-host-authentication lockout for v2.
- Per-IP registration/failure counters; proxy IP handling is opt-in.
- Session idle expiry after 15 minutes and absolute expiry after four hours.
- One active host and one active client socket per session across both relay paths.
- Heartbeat cleanup, bounded WebSocket message size, bounded relay buffers, and peer-pair retirement.
- Video-frame backpressure handling for message type 3 without inspecting opaque encrypted payloads.

Run behind TLS. Set `GUPT_TRUST_PROXY=1` only if a trusted reverse proxy prevents direct access and overwrites the forwarded client-IP header. The service stores sessions in process memory and is deployed as a single Cloud Run instance; process restarts or revision replacement can invalidate sessions. Distributed session storage, distributed rate limiting, and production user identity integration remain future work.

## Compatibility and deployment

The Common workflow deploys `services/signaling/` when the configured push branch triggers it. A successful deployment must be followed by checks of `/health` and end-to-end tests for legacy Windows, authenticated Mac, and mixed-version pairs. The legacy `/relay` route is enabled by default for compatibility; disable it only after all installed Windows clients have migrated.
