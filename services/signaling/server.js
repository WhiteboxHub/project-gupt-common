// Gupt Common authenticated signaling relay. Protocol based on jatin_dev.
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
const sessions = new Map();
const registration = new Map();
const ipFailures = new Map();
const isId = value => typeof value === 'string' && /^[0-9a-f]{8}$/.test(value);
// Behind a trusted proxy, opt in only when direct access is prevented and the proxy
// overwrites this header with the verified client IP (not an arbitrary client chain).
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  return process.env.GUPT_TRUST_PROXY === '1' && typeof forwarded === 'string'
    ? forwarded.split(',')[0].trim() : req.socket.remoteAddress;
}
function count(map, ip) {
  const now=Date.now();
  let entry=map.get(ip);
  if(!entry || entry.until<=now) { entry={count:0,until:now+LOCK_MS};map.set(ip,entry); }
  return ++entry.count;
}
function isLocked(ip) { const e=ipFailures.get(ip); return e && e.until>Date.now() && e.count>=MAX_FAILED*2; }
function json(res,status,body) {
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'});
  res.end(JSON.stringify(body));
}
function closeSocket(ws,reason) { if(ws && ws.readyState===WebSocket.OPEN) ws.close(1008,reason); }
function dropSession(id,session) {
  if(sessions.get(id)!==session) return;
  sessions.delete(id);
  closeSocket(session.hostWs,'Session expired');closeSocket(session.clientWs,'Session expired');
}
function getSession(id) {
  if(!isId(id)) return null;
  const s=sessions.get(id);
  if(s && (Date.now()>=s.expiresAt || Date.now()>=s.maxExpiresAt)) {dropSession(id,s);return null;}
  return s || null;
}
function refresh(s) {s.expiresAt=Math.min(Date.now()+IDLE_MS,s.maxExpiresAt);}
function secretEqual(secret,expected) {
  if(typeof secret!=='string' || !/^[0-9a-f]{64}$/.test(secret)) return false;
  return crypto.timingSafeEqual(Buffer.from(secret,'hex'),Buffer.from(expected,'hex'));
}
const server=http.createServer((req,res)=>{
  let parsed;try {parsed=new URL(req.url,'http://localhost');}catch{return json(res,400,{error:'Invalid request'});}
  if(req.method!=='GET') return json(res,405,{error:'Method not allowed'});
  if(parsed.pathname==='/' || parsed.pathname==='/health') return json(res,200,{status:'healthy',version:'1.3.0',relay:'/relay-v2'});
  if(parsed.pathname==='/register') {
    if(count(registration,clientIp(req))>30 || sessions.size>=MAX_SESSIONS) return json(res,429,{error:'Registration limit'});
    let sessionId;do {sessionId=crypto.randomBytes(4).toString('hex');}while(sessions.has(sessionId));
    const hostSecret=crypto.randomBytes(32).toString('hex');
    const now=Date.now();
    sessions.set(sessionId,{hostWs:null,clientWs:null,hostIp:clientIp(req),hostSecret,expiresAt:now+IDLE_MS,maxExpiresAt:now+MAX_MS,failedAttempts:0,lockedUntil:0});
    return json(res,200,{sessionId,hostSecret,expiresInMs:IDLE_MS});
  }
  if(parsed.pathname==='/join') {
    const s=getSession(parsed.searchParams.get('id'));
    return s?json(res,200,{hostIp:s.hostIp}):json(res,404,{error:'Invalid or expired session'});
  }
  return json(res,404,{error:'Not found'});
});
const relayWss=new WebSocket.Server({noServer:true,maxPayload:MAX_PAYLOAD,perMessageDeflate:false});
server.on('upgrade',(req,socket,head)=>{
  let parsed;try {parsed=new URL(req.url,'http://localhost');}catch{socket.destroy();return;}
  if(parsed.pathname!=='/relay-v2') {
    socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');return;
  }
  relayWss.handleUpgrade(req,socket,head,ws=>relayWss.emit('connection',ws,req));
});
relayWss.on('connection',(ws,req)=>{
  ws.on('error',()=>ws.terminate());
  ws.missedPings=0;ws.on('pong',()=>{ws.missedPings=0;});
  const p=new URL(req.url,'http://localhost');
  const role=p.searchParams.get('role'),id=p.searchParams.get('session'),ip=clientIp(req);
  const s=getSession(id);
  if(!s || (role!=='host' && role!=='client')) {ws.close(1008,'Invalid or expired session');return;}
  const slot=role==='host'?'hostWs':'clientWs',peerSlot=role==='host'?'clientWs':'hostWs';
  const locked=()=>s.lockedUntil>Date.now() || isLocked(ip);
  if(locked()){ws.close(1008,'Too many failed authentication attempts');return;}
  let authed=false;
  const timer=setTimeout(()=>{if(!authed)closeSocket(ws,'Authentication timeout');},AUTH_MS);timer.unref();
  ws.on('message',(data,isBinary)=>{
    if(getSession(id)!==s){closeSocket(ws,'Session expired');return;}
    if(!authed){
      if(isBinary || data.length>4096){closeSocket(ws,'Authentication required');return;}
      let auth;try{auth=JSON.parse(data.toString('utf8'));}catch{closeSocket(ws,'Invalid auth payload');return;}
      if(!auth || auth.type!=='relay_auth' || auth.role!==role || auth.sessionId!==id){closeSocket(ws,'Invalid auth message');return;}
      if(locked()){closeSocket(ws,'Too many failed authentication attempts');return;}
      if(role==='host' && !secretEqual(auth.hostSecret,s.hostSecret)){
        if(s.lockedUntil && s.lockedUntil<=Date.now()){s.failedAttempts=0;s.lockedUntil=0;}
        if(++s.failedAttempts>=MAX_FAILED)s.lockedUntil=Date.now()+LOCK_MS;
        count(ipFailures,ip);closeSocket(ws,'Authentication failed');return;
      }
      // Never evict an active participant just because another socket knows the session ID.
      if(s[slot] && s[slot]!==ws && s[slot].readyState!==WebSocket.CLOSED){
        closeSocket(ws,'Role already connected');return;
      }
      clearTimeout(timer);authed=true;s[slot]=ws;
      if(role==='host'){s.failedAttempts=0;s.lockedUntil=0;}
      refresh(s);ws.send(JSON.stringify({type:'relay_auth_ok',role,sessionId:id}));return;
    }
    if(s[slot]!==ws || !isBinary) return;
    refresh(s);
    const peer=s[peerSlot];
    if(!peer || peer.readyState!==WebSocket.OPEN)return;
    // Only drop explicitly typed video frames under soft backpressure.
    // Never guess encrypted packet content; close on hard queue limit.
    if(peer.bufferedAmount>MAX_BUFFERED){closeSocket(peer,'Relay backpressure');return;}
    if(role==='host' && data[0]===3 && peer.bufferedAmount>128*1024)return;
    peer.send(data,{binary:true},err=>{if(err)peer.terminate();});
  });
  ws.on('close',()=>{
    clearTimeout(timer);
    if(!authed || sessions.get(id)!==s || s[slot]!==ws)return;
    s[slot]=null;
    const peer=s[peerSlot];
    // Tell native clients about the departing peer, so they can reset consent.
    // Native adapters must gate capture/input independently, including direct WebRTC.
    if(peer && peer.readyState===WebSocket.OPEN) {
      peer.send(JSON.stringify({type:'peer_disconnected',role,sessionId:id}),err=>{if(err)peer.terminate();});
      // Retire this pair: a replacement must never inherit the previous peer's approval.
      closeSocket(peer,'Peer disconnected');
    }
  });
});
function cleanupExpiredSessions(){
  const now=Date.now();
  for(const [id,s] of sessions) if(now>=s.expiresAt || now>=s.maxExpiresAt)dropSession(id,s);
  for(const map of [registration,ipFailures])for(const [ip,e] of map)if(now>=e.until)map.delete(ip);
}
const pingInterval=setInterval(()=>{
  for(const ws of relayWss.clients){if(++ws.missedPings>2)ws.terminate();else if(ws.readyState===WebSocket.OPEN)ws.ping();}
},25000);pingInterval.unref();
const cleanupInterval=setInterval(cleanupExpiredSessions,60000);cleanupInterval.unref();
server.on('close',()=>{clearInterval(pingInterval);clearInterval(cleanupInterval);});
if(require.main===module)server.listen(Number(process.env.PORT||8080),()=>console.log('Gupt authenticated relay listening'));
module.exports={server,sessions,cleanupExpiredSessions,relayWss};
