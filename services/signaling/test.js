const assert=require('node:assert/strict');
const http=require('node:http');
const WS=require('ws');
const {server,sessions,cleanupExpiredSessions,relayWss}=require('./server');
const once=(ws,name)=>new Promise((resolve,reject)=>{ws.once(name,(...args)=>resolve(args));ws.once('error',reject);});
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 const get=path=>new Promise((resolve,reject)=>http.get('http://127.0.0.1:'+port+path,res=>{let body='';res.on('data',d=>body+=d);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(body)}));}).on('error',reject));
 const conn=(role,id,route='/relay-v2')=>{const ws=new WS('ws://127.0.0.1:'+port+route+'?role='+role+'&session='+id);return ws;};
 async function auth(role,id,secret){const ws=conn(role,id);await once(ws,'open');let message=once(ws,'message');ws.send(JSON.stringify({type:'relay_auth',role,sessionId:id,hostSecret:secret}));const [data,binary]=await message;assert.equal(binary,false);assert.equal(JSON.parse(data).type,'relay_auth_ok');return ws;}
 const methodCheck=await new Promise((resolve,reject)=>{const req=http.request('http://127.0.0.1:'+port+'/health',{method:'POST'},res=>{let body='';res.on('data',d=>body+=d);res.on('end',()=>resolve({status:res.statusCode,body}));});req.on('error',reject);req.end();});
 assert.equal(methodCheck.status,405);
 assert.equal((await get('/not-a-route')).status,404);
 assert.equal((await get('/join?id=not-valid')).status,404);
 const invalidRole=conn('admin','00000000');await once(invalidRole,'open');const invalidRoleClose=once(invalidRole,'close');assert.equal((await invalidRoleClose)[0],1008);
 const reg=await get('/register');assert.equal(reg.status,200);const {sessionId:id,hostSecret:secret}=reg.body;assert.match(id,/^[a-f0-9]{8}$/);assert.match(secret,/^[a-f0-9]{64}$/);
 assert.equal((await get('/join?id='+id)).status,200);
 await assert.rejects(once(conn('host',id,'/relay'),'open'),/404/);
 let bad=conn('host',id);await once(bad,'open');let closed=once(bad,'close');bad.send(Buffer.from([1,0,0,0,0]));assert.equal((await closed)[0],1008);
 bad=conn('host',id);await once(bad,'open');closed=once(bad,'close');bad.send(JSON.stringify({type:'relay_auth',role:'host',sessionId:id,hostSecret:'0'.repeat(64)}));assert.equal((await closed)[0],1008);
 const host=await auth('host',id,secret);
 const duplicateHost=conn('host',id);await once(duplicateHost,'open');const duplicateHostClose=once(duplicateHost,'close');duplicateHost.send(JSON.stringify({type:'relay_auth',role:'host',sessionId:id,hostSecret:secret}));assert.equal((await duplicateHostClose)[0],1008);
 const client=await auth('client',id);
 bad=conn('client',id);await once(bad,'open');closed=once(bad,'close');bad.send(JSON.stringify({type:'relay_auth',role:'client',sessionId:id}));assert.equal((await closed)[0],1008);
 for(const type of [1,5,19,21,17]){const packet=Buffer.from([type,1,0,0,0,9]);const receive=once(host,'message');client.send(packet);const [data,binary]=await receive;assert.equal(binary,true);assert.deepEqual(data,packet);}
 const recv=once(client,'message');host.send(Buffer.from([3,1,0,0,0,9]));assert.equal((await recv)[1],true);
 const notice=once(host,'message');const hostClosed=once(host,'close');client.close();assert.equal(JSON.parse((await notice)[0]).type,'peer_disconnected');assert.equal((await hostClosed)[0],1008);
 const replacementHost=await auth('host',id,secret);const replacementClient=await auth('client',id);
 const replacementReceive=once(replacementHost,'message');replacementClient.send(Buffer.from([1,0,0,0,0]));assert.equal((await replacementReceive)[1],true);
 replacementClient.close();
 const reg2=await get('/register');sessions.get(reg2.body.sessionId).expiresAt=Date.now()-1;cleanupExpiredSessions();assert.equal((await get('/join?id='+reg2.body.sessionId)).status,404);
 const reg3=await get('/register');const lockedId=reg3.body.sessionId;
 for(let i=0;i<5;i++){const w=conn('host',lockedId);await once(w,'open');const c=once(w,'close');w.send(JSON.stringify({type:'relay_auth',role:'host',sessionId:lockedId,hostSecret:'0'.repeat(64)}));assert.equal((await c)[0],1008);}
 const locked=conn('host',lockedId);const lockClose=once(locked,'close');await once(locked,'open');const [code,reason]=await lockClose;assert.equal(code,1008);assert.match(reason.toString(),/Too many failed/);
 host.close();console.log('PASS: HTTP method/path validation, registration/join validation, invalid role, legacy route rejection, pre-auth rejection, host credentials, duplicate host/client protection, binary forwarding, peer disconnect, session expiration, failed-auth lockout');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{for(const ws of relayWss.clients)ws.terminate();server.close();});
