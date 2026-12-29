const assert = require('node:assert/strict');
const http = require('node:http');
const WS = require('ws');
const {
  server,
  sessions,
  cleanupExpiredSessions,
  relayWss,
  legacyRelayWss,
  signalingWss,
  legacySignalSessions,
  LEGACY_RELAY_ENABLED
} = require('./server');

const once = (emitter, event) => new Promise((resolve, reject) => {
  const onEvent = (...args) => {
    emitter.removeListener('error', onError);
    resolve(args);
  };
  const onError = error => {
    emitter.removeListener(event, onEvent);
    reject(error);
  };
  emitter.once(event, onEvent);
  emitter.once('error', onError);
});

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  const get = path => new Promise((resolve, reject) => {
    http.get(base + path, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(body); } catch { parsed = body; }
        resolve({ status: res.statusCode, body: parsed });
      });
    }).on('error', reject);
  });
  const conn = (role, id, route = '/relay-v2') =>
    new WS('ws://127.0.0.1:' + port + route + '?role=' + role + '&session=' + id);
  const signalConn = () => new WS('ws://127.0.0.1:' + port + '/');

  async function auth(role, id, secret) {
    const ws = conn(role, id);
    const opened = once(ws, 'open');
    await opened;
    const message = once(ws, 'message');
    ws.send(JSON.stringify({ type: 'relay_auth', role, sessionId: id, hostSecret: secret }));
    const [data, binary] = await message;
    assert.equal(binary, false);
    assert.equal(JSON.parse(data).type, 'relay_auth_ok');
    return ws;
  }

  const methodCheck = await new Promise((resolve, reject) => {
    const req = http.request(base + '/health', { method: 'POST' }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(methodCheck.status, 405);
  assert.equal((await get('/not-a-route')).status, 404);
  const health = await get('/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.version, '1.4.0');
  assert.equal(health.body.legacyRelay, LEGACY_RELAY_ENABLED ? '/relay' : null);
  assert.equal((await get('/join?id=not-valid')).status, 404);

  // Legacy Windows HTTP registration and join response shape.
  const reg = await get('/register');
  assert.equal(reg.status, 200);
  const id = reg.body.sessionId;
  const secret = reg.body.hostSecret;
  assert.match(id, /^[a-f0-9]{8}$/);
  assert.match(secret, /^[a-f0-9]{64}$/);
  assert.equal((await get('/join?id=' + id)).body.hostIp, '127.0.0.1');

  // Authenticated v2 must reject traffic before relay_auth.
  const bad = conn('host', id);
  const badOpened = once(bad, 'open');
  const badClosed = once(bad, 'close');
  await badOpened;
  bad.send(Buffer.from([1, 0, 0, 0, 0]));
  assert.equal((await badClosed)[0], 1008);

  const badSecret = conn('host', id);
  const badSecretOpened = once(badSecret, 'open');
  const badSecretClosed = once(badSecret, 'close');
  await badSecretOpened;
  badSecret.send(JSON.stringify({
    type: 'relay_auth', role: 'host', sessionId: id, hostSecret: '0'.repeat(64)
  }));
  assert.equal((await badSecretClosed)[0], 1008);

  const host = await auth('host', id, secret);
  const duplicateHost = conn('host', id);
  const duplicateHostOpened = once(duplicateHost, 'open');
  const duplicateHostClosed = once(duplicateHost, 'close');
  await duplicateHostOpened;
  duplicateHost.send(JSON.stringify({
    type: 'relay_auth', role: 'host', sessionId: id, hostSecret: secret
  }));
  assert.equal((await duplicateHostClosed)[0], 1008);

  const client = await auth('client', id);
  for (const type of [1, 5, 19, 21, 17]) {
    const packet = Buffer.from([type, 1, 0, 0, 0, 9]);
    const receive = once(host, 'message');
    client.send(packet);
    const [data, binary] = await receive;
    assert.equal(binary, true);
    assert.deepEqual(data, packet);
  }

  // Common RecordingState (22) notifications must pass through authenticated relay unchanged.
  for (const state of [1, 0]) {
    const recordingPacket = Buffer.from([22, 1, 0, 0, 0, state]);
    const receive = once(host, 'message');
    client.send(recordingPacket);
    const [data, binary] = await receive;
    assert.equal(binary, true);
    assert.deepEqual(data, recordingPacket);
  }

  const v2Reverse = once(client, 'message');
  host.send(Buffer.from([3, 1, 0, 0, 0, 9]));
  assert.equal((await v2Reverse)[1], true);

  // Retire the v2 pair and verify reconnect still works.
  const hostNotice = once(host, 'message');
  const hostClosed = once(host, 'close');
  client.close();
  assert.equal(JSON.parse((await hostNotice)[0]).type, 'peer_disconnected');
  assert.equal((await hostClosed)[0], 1008);

  const replacementHost = await auth('host', id, secret);
  const replacementClient = await auth('client', id);
  const replacementReceive = once(replacementHost, 'message');
  replacementClient.send(Buffer.from([5, 1, 0, 0, 0, 9]));
  assert.equal((await replacementReceive)[1], true);
  const replacementHostClosed = once(replacementHost, 'close');
  replacementClient.close();
  assert.equal((await replacementHostClosed)[0], 1008);

  // Two deployed Windows v1.2 clients can still communicate over /relay.
  const regLegacy = await get('/register');
  const legacyId = regLegacy.body.sessionId;
  const legacyHost = conn('host', legacyId, '/relay');
  const legacyHostOpened = once(legacyHost, 'open');
  await legacyHostOpened;
  const legacyClient = conn('client', legacyId, '/relay');
  const legacyClientOpened = once(legacyClient, 'open');
  const legacyJoinNotice = once(legacyHost, 'message');
  await legacyClientOpened;
  assert.equal(JSON.parse((await legacyJoinNotice)[0]).type, 'client_relay_connected');
  const legacyForward = once(legacyHost, 'message');
  const legacyPacket = Buffer.from([1, 0, 0, 0, 0, 96]);
  legacyClient.send(legacyPacket);
  assert.deepEqual((await legacyForward)[0], legacyPacket);
  const legacyReverse = once(legacyClient, 'message');
  legacyHost.send(Buffer.from([3, 1, 0, 0, 0, 9]));
  assert.equal((await legacyReverse)[1], true);
  const legacyPeerClosed = once(legacyHost, 'close');
  legacyClient.close();
  assert.equal((await legacyPeerClosed)[0], 1008);

  // Deployed Windows v1.2 host (/relay) interoperates with an authenticated v2 client.
  const regMixedA = await get('/register');
  const mixedIdA = regMixedA.body.sessionId;
  const mixedHost = conn('host', mixedIdA, '/relay');
  const mixedHostOpened = once(mixedHost, 'open');
  await mixedHostOpened;
  const mixedClient = await auth('client', mixedIdA);
  const mixedReceive = once(mixedHost, 'message');
  const mixedPacket = Buffer.from([1, 0, 0, 0, 0, 96]);
  mixedClient.send(mixedPacket);
  assert.deepEqual((await mixedReceive)[0], mixedPacket);
  const mixedReverse = once(mixedClient, 'message');
  mixedHost.send(Buffer.from([3, 1, 0, 0, 0, 9]));
  assert.equal((await mixedReverse)[1], true);
  // A legacy Windows peer only receives a WebSocket close, not v2 control JSON.
  const mixedHostClosed = once(mixedHost, 'close');
  mixedClient.close();
  assert.equal((await mixedHostClosed)[0], 1008);

  // An authenticated v2 host can also serve a legacy Windows client.
  const regMixedB = await get('/register');
  const mixedIdB = regMixedB.body.sessionId;
  const mixedHostV2 = await auth('host', mixedIdB, regMixedB.body.hostSecret);
  const mixedClientLegacy = conn('client', mixedIdB, '/relay');
  const mixedClientLegacyOpened = once(mixedClientLegacy, 'open');
  await mixedClientLegacyOpened;
  const v2HostReceive = once(mixedHostV2, 'message');
  mixedClientLegacy.send(Buffer.from([1, 0, 0, 0, 0, 96]));
  assert.equal((await v2HostReceive)[1], true);
  const legacyClientReceive = once(mixedClientLegacy, 'message');
  mixedHostV2.send(Buffer.from([3, 1, 0, 0, 0, 9]));
  assert.equal((await legacyClientReceive)[1], true);
  const v2HostDisconnect = once(mixedHostV2, 'message');
  const v2HostClosed = once(mixedHostV2, 'close');
  mixedClientLegacy.close();
  assert.equal(JSON.parse((await v2HostDisconnect)[0]).type, 'peer_disconnected');
  assert.equal((await v2HostClosed)[0], 1008);

  // Invalid upgrade requests must be rejected before HTTP 101 Switching Protocols.
  const expectUpgradeRejected = async (role, sessionId, route, expectedStatus) => {
    const ws = conn(role, sessionId, route);
    const status = await new Promise((resolve, reject) => {
      ws.once('open', () => reject(new Error(`Unexpected HTTP 101 open for ${route}?role=${role}&session=${sessionId}`)));
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode);
      });
      ws.once('error', reject);
    });
    assert.equal(status, expectedStatus);
  };

  await expectUpgradeRejected('admin', id, '/relay', 400);
  await expectUpgradeRejected('host', 'ERROR', '/relay', 400);
  await expectUpgradeRejected('client', 'deadbeef', '/relay', 404);
  await expectUpgradeRejected('admin', id, '/relay-v2', 400);
  await expectUpgradeRejected('host', 'ERROR', '/relay-v2', 400);
  await expectUpgradeRejected('client', 'deadbeef', '/relay-v2', 404);

  // Preserve the old register_host/join_session/signal WebSocket protocol.
  const signalHost = signalConn();
  await once(signalHost, 'open');
  const hostRegistered = once(signalHost, 'message');
  signalHost.send(JSON.stringify({ type: 'register_host' }));
  const hostRegistration = JSON.parse((await hostRegistered)[0]);
  assert.equal(hostRegistration.type, 'host_registered');
  assert.match(hostRegistration.sessionId, /^[a-f0-9]{8}$/);
  // The deployed server's /join endpoint also resolves WebSocket-registered hosts.
  assert.equal(
    (await get('/join?id=' + hostRegistration.sessionId)).body.hostIp,
    '127.0.0.1'
  );

  const signalClient = signalConn();
  await once(signalClient, 'open');
  const sessionJoined = once(signalClient, 'message');
  const clientConnected = once(signalHost, 'message');
  signalClient.send(JSON.stringify({
    type: 'join_session', sessionId: hostRegistration.sessionId
  }));
  const joined = JSON.parse((await sessionJoined)[0]);
  assert.equal(joined.type, 'session_joined');
  assert.equal(joined.hostIp, '127.0.0.1');
  assert.equal(JSON.parse((await clientConnected)[0]).type, 'client_connected');

  const signalPayload = { type: 'offer', sdp: 'test-sdp' };
  const signalForward = once(signalClient, 'message');
  signalHost.send(JSON.stringify({ type: 'signal', payload: signalPayload }));
  assert.deepEqual(JSON.parse((await signalForward)[0]), {
    type: 'signal', payload: signalPayload
  });

  const peerDisconnected = once(signalHost, 'message');
  signalClient.close();
  assert.equal(JSON.parse((await peerDisconnected)[0]).type, 'peer_disconnected');
  assert.equal(legacySignalSessions.has(hostRegistration.sessionId), false);
  signalHost.close();

  // Expiry removes HTTP/v2 relay sessions and legacy signaling sessions.
  const regExpired = await get('/register');
  const expiredId = regExpired.body.sessionId;
  sessions.get(expiredId).expiresAt = Date.now() - 1;
  cleanupExpiredSessions();
  assert.equal((await get('/join?id=' + expiredId)).status, 404);
  await expectUpgradeRejected('host', expiredId, '/relay-v2', 404);
  await expectUpgradeRejected('host', expiredId, '/relay', 404);

  const staleLegacyWs = signalConn();
  await once(staleLegacyWs, 'open');
  const staleRegistered = once(staleLegacyWs, 'message');
  staleLegacyWs.send(JSON.stringify({ type: 'register_host' }));
  const staleId = JSON.parse((await staleRegistered)[0]).sessionId;
  legacySignalSessions.get(staleId).expiresAt = Date.now() - 1;
  const staleClosed = once(staleLegacyWs, 'close');
  cleanupExpiredSessions();
  assert.equal(legacySignalSessions.has(staleId), false);
  assert.equal((await staleClosed)[0], 1008);

  // Host authentication lockout rejects subsequent upgrades with HTTP 429 before 101.
  const regLocked = await get('/register');
  const lockedId = regLocked.body.sessionId;
  for (let i = 0; i < 5; i++) {
    const ws = conn('host', lockedId);
    const opened = once(ws, 'open');
    const closed = once(ws, 'close');
    await opened;
    ws.send(JSON.stringify({
      type: 'relay_auth', role: 'host', sessionId: lockedId, hostSecret: '0'.repeat(64)
    }));
    assert.equal((await closed)[0], 1008);
  }
  await expectUpgradeRejected('host', lockedId, '/relay-v2', 429);

  console.log(
    'PASS: pre-upgrade validation (400/404/429 before 101), legacySignalSessions expiry, ' +
    'deployed Windows v1.2 HTTP and relay, Windows-to-Windows /relay, ' +
    'both mixed /relay and /relay-v2 directions, authenticated v2, legacy signaling ' +
    'WebSocket, binary forwarding, peer retirement, expiry, and authentication lockout'
  );
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const wss of [relayWss, legacyRelayWss, signalingWss]) {
      for (const ws of wss.clients) ws.terminate();
    }
    server.close();
  });
