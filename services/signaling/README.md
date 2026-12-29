# GUPT signaling and relay

Run `npm ci`, `npm test`, and `npm start` from this directory.

## Supported clients

The service supports both relay generations through one session registry:

- **Legacy Windows v1.2:** `GET /register`, `GET /join?id=SESSION`, and `/relay?role=host|client&session=SESSION`. The relay forwards binary application messages without a WebSocket authentication frame, matching the deployed `project-gupt-windows-app` `main` branch.
- **Authenticated v2:** the same HTTP registration fields and `/relay-v2?role=host|client&session=SESSION`. The host sends a `relay_auth` JSON message containing its `hostSecret`; the client sends `relay_auth` with its role and session ID. Both wait for `relay_auth_ok` before sending binary messages.
- **Cross-version sessions:** `/relay` and `/relay-v2` participants occupy the same host/client slots. A legacy Windows peer can therefore communicate with a v2 Mac peer without changing the binary desktop protocol.
- **Legacy signaling WebSocket:** the original `register_host`, `join_session`, and `signal` message flow remains available on the default WebSocket path for older clients.

## Security and migration

The legacy `/relay` path is intentionally unauthenticated for compatibility with already-deployed Windows clients. It uses the registered eight-character session ID as its admission locator and does not provide the v2 host-secret protection. Application-level host approval must still be enforced by the desktop client.

The legacy relay is enabled by default to preserve existing deployments. Set `GUPT_ENABLE_LEGACY_RELAY=0` to reject new `/relay` connections after all legacy clients have been upgraded. Do not leave the compatibility route enabled indefinitely without a migration decision.

Both relay paths share session expiry, active-role ownership, message-size limits, backpressure handling, heartbeat cleanup, and peer-pair retirement. Keep the service behind TLS. Set `GUPT_TRUST_PROXY=1` only when a trusted proxy prevents direct access and overwrites the forwarded client-IP header.

## Local development

```sh
npm ci
npm test
npm start
```

Health check: `http://127.0.0.1:8080/health`. It reports the server version and whether the legacy relay is enabled.
