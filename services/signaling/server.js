// GUPT Common signaling service.
// Supports the deployed Windows v1.2 contract (/relay) and authenticated v2 (/relay-v2).
const WebSocket = require('ws');
const crypto = require('crypto');
const http = require('http');

const IDLE_MS = 15 * 60 * 1000;
const MAX_MS = 4 * 60 * 60 * 1000;
const AUTH_MS = 5000;
const LOCK_MS = 60000;
const MAX_FAILED = 5;
const MAX_PAYLOAD = 16 * 1024 * 1024;
const MAX_BUFFERED = 32 * 1024 * 1024;
const MAX_SESSIONS = 10000;
const LEGACY_RELAY_ENABLED = process.env.GUPT_ENABLE_LEGACY_RELAY !== '0';

const sessions = new Map();              // Shared /register session state for both relay protocols.
const legacySignalSessions = new Map();  // Old register_host/join_session WebSocket signaling contract.
const registration = new Map();
const ipFailures = new Map();

const isId = value => typeof value === 'string' && /^[0-9a-f]{8}$/.test(value);

// Behind a trusted proxy, opt in only when direct access is prevented and the proxy
// overwrites this header with the verified client IP (not an arbitrary client chain).
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  return process.env.GUPT_TRUST_PROXY === '1' && typeof forwarded === 'string'
    ? forwarded.split(',')[0].trim()
    : req.socket.remoteAddress;
}

function count(map, ip) {
  const now = Date.now();
  let entry = map.get(ip);
  if (!entry || entry.until <= now) {
    entry = { count: 0, until: now + LOCK_MS };
    map.set(ip, entry);
  }
  return ++entry.count;
}

function isLocked(ip) {
  const entry = ipFailures.get(ip);
  return !!entry && entry.until > Date.now() && entry.count >= MAX_FAILED * 2;
}

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify(body));
}

function closeSocket(ws, reason) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.close(1008, reason);
}

function rejectUpgrade(socket, statusCode, reason) {
  const body = JSON.stringify({ error: reason });
  socket.end(
    `HTTP/1.1 ${statusCode} ${http.STATUS_CODES[statusCode] || 'Error'}\r\n` +
    'Content-Type: application/json\r\n' +
    'Cache-Control: no-store\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    'Connection: close\r\n\r\n' +
    body
  );
}

function dropSession(id, session) {
  if (sessions.get(id) !== session) return;
  sessions.delete(id);
  closeSocket(session.hostWs, 'Session expired');
  closeSocket(session.clientWs, 'Session expired');
}

function getSession(id) {
  if (!isId(id)) return null;
  const session = sessions.get(id);
  if (session && (Date.now() >= session.expiresAt || Date.now() >= session.maxExpiresAt)) {
    dropSession(id, session);
    return null;
  }
  return session || null;
}

function refresh(session) {
  session.expiresAt = Math.min(Date.now() + IDLE_MS, session.maxExpiresAt);
}

function secretEqual(secret, expected) {
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret)) return false;
  return crypto.timingSafeEqual(Buffer.from(secret, 'hex'), Buffer.from(expected, 'hex'));
}

const server = http.createServer((req, res) => {
  let parsed;
  try {
    parsed = new URL(req.url, 'http://localhost');
  } catch {
    return json(res, 400, { error: 'Invalid request' });
  }

  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });

  if (parsed.pathname === '/' || parsed.pathname === '/health') {
    return json(res, 200, {
      status: 'healthy',
      version: '1.4.0',
      relay: '/relay-v2',
      legacyRelay: LEGACY_RELAY_ENABLED ? '/relay' : null
    });
  }

  // Compatible with the deployed Windows main-branch server. The additional hostSecret
  // field is ignored by the older C++ client and used by authenticated v2 clients.
  if (parsed.pathname === '/register') {
    const ip = clientIp(req);
    if (count(registration, ip) > 30 || sessions.size >= MAX_SESSIONS) {
      return json(res, 429, { error: 'Registration limit' });
    }

    let sessionId;
    do {
      sessionId = crypto.randomBytes(4).toString('hex');
    } while (sessions.has(sessionId));

    const hostSecret = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    sessions.set(sessionId, {
      hostWs: null,
      clientWs: null,
      hostIp: ip,
      hostSecret,
      expiresAt: now + IDLE_MS,
      maxExpiresAt: now + MAX_MS,
      failedAttempts: 0,
      lockedUntil: 0
    });

    return json(res, 200, { sessionId, hostSecret, expiresInMs: IDLE_MS });
  }

  if (parsed.pathname === '/join') {
    const id = parsed.searchParams.get('id');
    const session = getSession(id);
    const legacySignalSession = legacySignalSessions.get(id);
    const hostIp = session?.hostIp || legacySignalSession?.hostIp;
    return hostIp
      ? json(res, 200, { hostIp })
      : json(res, 404, { error: 'Invalid or expired session' });
  }

  return json(res, 404, { error: 'Not found' });
});

const relayWss = new WebSocket.Server({
  noServer: true,
  maxPayload: MAX_PAYLOAD,
  perMessageDeflate: false
});
const legacyRelayWss = new WebSocket.Server({
  noServer: true,
  maxPayload: MAX_PAYLOAD,
  perMessageDeflate: false
});
const signalingWss = new WebSocket.Server({
  noServer: true,
  maxPayload: 1024 * 1024,
  perMessageDeflate: false
});

// Route both relay generations explicitly. Other paths retain the original
// register_host/join_session/signal WebSocket signaling behavior.
server.on('upgrade', (req, socket, head) => {
  let parsed;
  try {
    parsed = new URL(req.url, 'http://localhost');
  } catch {
    socket.destroy();
    return;
  }

  if (parsed.pathname === '/relay-v2') {
    const role = parsed.searchParams.get('role');
    const id = parsed.searchParams.get('session');
    if (role !== 'host' && role !== 'client') {
      rejectUpgrade(socket, 400, 'Invalid role');
      return;
    }
    if (!isId(id)) {
      rejectUpgrade(socket, 400, 'Invalid session ID');
      return;
    }
    const session = getSession(id);
    if (!session) {
      rejectUpgrade(socket, 404, 'Invalid or expired session');
      return;
    }
    if (session.lockedUntil > Date.now() || isLocked(clientIp(req))) {
      rejectUpgrade(socket, 429, 'Too many failed authentication attempts');
      return;
    }
    relayWss.handleUpgrade(req, socket, head, ws => relayWss.emit('connection', ws, req));
    return;
  }

  if (parsed.pathname === '/relay') {
    if (!LEGACY_RELAY_ENABLED) {
      rejectUpgrade(socket, 410, 'Legacy relay disabled');
      return;
    }
    const role = parsed.searchParams.get('role');
    const id = parsed.searchParams.get('session');
    if (role !== 'host' && role !== 'client') {
      rejectUpgrade(socket, 400, 'Invalid role');
      return;
    }
    if (!isId(id)) {
      rejectUpgrade(socket, 400, 'Invalid session ID');
      return;
    }
    if (!getSession(id)) {
      rejectUpgrade(socket, 404, 'Invalid or expired session');
      return;
    }
    legacyRelayWss.handleUpgrade(req, socket, head, ws => legacyRelayWss.emit('connection', ws, req));
    return;
  }

  signalingWss.handleUpgrade(req, socket, head, ws => signalingWss.emit('connection', ws, req));
});

// Shared relay slots allow a Windows /relay peer to communicate with a Mac
// /relay-v2 peer. Each socket still follows the authentication rules of its route.
function attachRelayPeer(ws, session, role, protocolVersion) {
  const slot = role === 'host' ? 'hostWs' : 'clientWs';
  const peerSlot = role === 'host' ? 'clientWs' : 'hostWs';

  if (session[slot] && session[slot] !== ws && session[slot].readyState !== WebSocket.CLOSED) {
    closeSocket(ws, 'Role already connected');
    return false;
  }

  session[slot] = ws;
  ws._guptSession = session;
  ws._guptRole = role;
  ws._guptProtocol = protocolVersion;
  refresh(session);

  if (protocolVersion === 'legacy' && role === 'client') {
    const host = session.hostWs;
    // This notification is part of the deployed Windows relay contract.
    if (host && host.readyState === WebSocket.OPEN && host._guptProtocol === 'legacy') {
      host.send(JSON.stringify({ type: 'client_relay_connected' }));
    }
  }

  ws.on('message', (data, isBinary) => {
    if (session[slot] !== ws || sessions.get(ws._guptSessionId) !== session || !isBinary) return;
    refresh(session);
    const peer = session[peerSlot];
    if (!peer || peer.readyState !== WebSocket.OPEN) return;

    if (peer.bufferedAmount > MAX_BUFFERED) {
      closeSocket(peer, 'Relay backpressure');
      return;
    }

    // Preserve the existing v2 video-frame soft-drop policy.
    if (role === 'host' && isBinary && data.length > 0 && data[0] === 3 &&
        peer.bufferedAmount > 128 * 1024) return;

    peer.send(data, { binary: true }, err => {
      if (err) peer.terminate();
    });
  });

  ws.on('close', () => {
    if (sessions.get(ws._guptSessionId) !== session || session[slot] !== ws) return;
    session[slot] = null;

    const peer = session[peerSlot];
    if (peer && peer.readyState === WebSocket.OPEN) {
      // The deployed legacy Windows relay expects only binary desktop packets.
      // Newer v2 clients consume this control event to reset approval state.
      if (peer._guptProtocol === 'v2') {
        peer.send(JSON.stringify({
          type: 'peer_disconnected',
          role,
          sessionId: ws._guptSessionId
        }), err => {
          if (err) peer.terminate();
        });
      }
      // Retire the pair so reconnecting cannot inherit previous host approval.
      closeSocket(peer, 'Peer disconnected');
    }
  });

  return true;
}

relayWss.on('connection', (ws, req) => {
  const parsed = new URL(req.url, 'http://localhost');
  const role = parsed.searchParams.get('role');
  const id = parsed.searchParams.get('session');
  const ip = clientIp(req);
  const session = getSession(id);

  ws.on('error', () => ws.terminate());
  ws.missedPings = 0;
  ws.on('pong', () => {
    ws.missedPings = 0;
    if (session) refresh(session);
  });

  if (!session || (role !== 'host' && role !== 'client')) {
    closeSocket(ws, 'Invalid or expired session');
    return;
  }

  const locked = () => session.lockedUntil > Date.now() || isLocked(ip);
  if (locked()) {
    closeSocket(ws, 'Too many failed authentication attempts');
    return;
  }

  let authenticated = false;
  const timer = setTimeout(() => {
    if (!authenticated) closeSocket(ws, 'Authentication timeout');
  }, AUTH_MS);
  timer.unref();

  ws.on('message', (data, isBinary) => {
    if (getSession(id) !== session) {
      closeSocket(ws, 'Session expired');
      return;
    }

    if (!authenticated) {
      if (isBinary || data.length > 4096) {
        closeSocket(ws, 'Authentication required');
        return;
      }

      let auth;
      try {
        auth = JSON.parse(data.toString('utf8'));
      } catch {
        closeSocket(ws, 'Invalid auth payload');
        return;
      }

      if (!auth || auth.type !== 'relay_auth' || auth.role !== role || auth.sessionId !== id) {
        closeSocket(ws, 'Invalid auth message');
        return;
      }
      if (locked()) {
        closeSocket(ws, 'Too many failed authentication attempts');
        return;
      }
      if (role === 'host' && !secretEqual(auth.hostSecret, session.hostSecret)) {
        if (session.lockedUntil && session.lockedUntil <= Date.now()) {
          session.failedAttempts = 0;
          session.lockedUntil = 0;
        }
        if (++session.failedAttempts >= MAX_FAILED) session.lockedUntil = Date.now() + LOCK_MS;
        count(ipFailures, ip);
        closeSocket(ws, 'Authentication failed');
        return;
      }

      authenticated = true;
      clearTimeout(timer);
      ws._guptSessionId = id;
      if (!attachRelayPeer(ws, session, role, 'v2')) return;

      if (role === 'host') {
        session.failedAttempts = 0;
        session.lockedUntil = 0;
      }
      ws.send(JSON.stringify({ type: 'relay_auth_ok', role, sessionId: id }));
      return;
    }

    if (session[role === 'host' ? 'hostWs' : 'clientWs'] !== ws || !isBinary) return;
  });

  ws.on('close', () => clearTimeout(timer));
});

// Legacy Windows v1.2 transparent relay. It intentionally does not require relay_auth.
// Disable after all deployed Windows clients have migrated by setting GUPT_ENABLE_LEGACY_RELAY=0.
legacyRelayWss.on('connection', (ws, req) => {
  const parsed = new URL(req.url, 'http://localhost');
  const role = parsed.searchParams.get('role');
  const id = parsed.searchParams.get('session');
  const session = getSession(id);

  ws.on('error', () => ws.terminate());
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
    if (session) refresh(session);
  });

  if (!LEGACY_RELAY_ENABLED || !session || (role !== 'host' && role !== 'client')) {
    closeSocket(ws, 'Invalid or expired session');
    return;
  }

  ws._guptSessionId = id;
  if (!attachRelayPeer(ws, session, role, 'legacy')) return;
});

// Original signaling WebSocket protocol: register_host, join_session, and signal.
signalingWss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', function heartbeat() { this.isAlive = true; });
  ws.on('error', () => ws.terminate());

  const ip = clientIp(req);
  ws.on('message', message => {
    try {
      const data = JSON.parse(message.toString('utf8'));
      switch (data.type) {
        case 'register_host': {
          let sessionId;
          do {
            sessionId = crypto.randomBytes(4).toString('hex');
          } while (sessions.has(sessionId) || legacySignalSessions.has(sessionId));

          const now = Date.now();
          legacySignalSessions.set(sessionId, {
            hostWs: ws,
            clientWs: null,
            hostIp: ip,
            createdAt: now,
            expiresAt: now + IDLE_MS,
            maxExpiresAt: now + MAX_MS
          });
          ws.sessionId = sessionId;
          ws.role = 'host';
          ws.send(JSON.stringify({ type: 'host_registered', sessionId }));
          break;
        }

        case 'join_session': {
          const sessionId = data.sessionId;
          const session = legacySignalSessions.get(sessionId);
          if (!session || !session.hostWs || session.hostWs.readyState !== WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: 'Invalid Session' }));
            return;
          }
          if (session.clientWs && session.clientWs.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: 'Session active' }));
            return;
          }

          refresh(session);
          session.clientWs = ws;
          ws.sessionId = sessionId;
          ws.role = 'client';
          ws.send(JSON.stringify({ type: 'session_joined', hostIp: session.hostIp }));
          session.hostWs.send(JSON.stringify({ type: 'client_connected' }));
          break;
        }

        case 'signal': {
          const session = legacySignalSessions.get(ws.sessionId);
          if (!session) return;
          refresh(session);
          const target = ws.role === 'host' ? session.clientWs : session.hostWs;
          if (target && target.readyState === WebSocket.OPEN) {
            target.send(JSON.stringify({ type: 'signal', payload: data.payload }));
          }
          break;
        }

        default:
          break;
      }
    } catch (err) {
      console.error('[WS ERROR]', err.message);
    }
  });

  ws.on('close', () => {
    if (!ws.sessionId) return;
    const session = legacySignalSessions.get(ws.sessionId);
    if (!session) return;

    const target = ws.role === 'host' ? session.clientWs : session.hostWs;
    if (target && target.readyState === WebSocket.OPEN) {
      target.send(JSON.stringify({ type: 'peer_disconnected' }));
    }
    legacySignalSessions.delete(ws.sessionId);
  });
});

function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now >= session.expiresAt || now >= session.maxExpiresAt) dropSession(id, session);
  }
  for (const [id, session] of legacySignalSessions) {
    if (now >= session.expiresAt || now >= session.maxExpiresAt) {
      legacySignalSessions.delete(id);
      closeSocket(session.hostWs, 'Session expired');
      closeSocket(session.clientWs, 'Session expired');
    }
  }
  for (const map of [registration, ipFailures]) {
    for (const [ip, entry] of map) {
      if (now >= entry.until) map.delete(ip);
    }
  }
}

const relayPingInterval = setInterval(() => {
  for (const ws of relayWss.clients) {
    if (++ws.missedPings > 2) ws.terminate();
    else if (ws.readyState === WebSocket.OPEN) ws.ping();
  }
}, 25000);
relayPingInterval.unref();

const legacyRelayPingInterval = setInterval(() => {
  for (const ws of legacyRelayWss.clients) {
    if (ws.isAlive === false) ws.terminate();
    else {
      ws.isAlive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
  }
}, 30000);
legacyRelayPingInterval.unref();

const signalingPingInterval = setInterval(() => {
  for (const ws of signalingWss.clients) {
    if (ws.isAlive === false) ws.terminate();
    else {
      ws.isAlive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
  }
}, 30000);
signalingPingInterval.unref();

const cleanupInterval = setInterval(cleanupExpiredSessions, 60000);
cleanupInterval.unref();

server.on('close', () => {
  clearInterval(relayPingInterval);
  clearInterval(legacyRelayPingInterval);
  clearInterval(signalingPingInterval);
  clearInterval(cleanupInterval);
});

if (require.main === module) {
  server.listen(Number(process.env.PORT || 8080), () => {
    console.log('GUPT signaling server listening (legacy /relay and authenticated /relay-v2)');
  });
}

module.exports = {
  server,
  sessions,
  cleanupExpiredSessions,
  relayWss,
  legacyRelayWss,
  signalingWss,
  legacySignalSessions,
  LEGACY_RELAY_ENABLED
};
