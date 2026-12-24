import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {MessageType,encodeRecordingState,decodeRecordingState,encodeClipboardText,encodeKeyboard,decodeMessages,encodeWebRtcOffer,encodeWebRtcCandidate,decodeWebRtcSdp,decodeWebRtcCandidate} from '../js/remote-desktop.mjs';
assert.equal(Object.keys(MessageType).length,22);
assert.equal(MessageType.RecordingState,22);
const recordingOn=encodeRecordingState(true);
assert.deepEqual([...recordingOn],[22,1,0,0,0,1]);
const recordingOff=decodeMessages(encodeRecordingState(false))[0];
assert.equal(recordingOff.type,MessageType.RecordingState);
assert.equal(decodeRecordingState(recordingOff.payload),false);
assert.equal(decodeRecordingState(Uint8Array.of(1)),true);
assert.equal(decodeRecordingState(Uint8Array.of(2)),null);
assert.equal(decodeRecordingState(new Uint8Array()),null);
assert.deepEqual([...encodeClipboardText('abc')],[8,3,0,0,0,97,98,99]);
assert.deepEqual([...encodeKeyboard(0x1234,true)],[5,3,0,0,0,0x34,0x12,1]);
const offer=encodeWebRtcOffer('sess','host','v=0\r\n');
const m=decodeMessages(offer)[0];assert.equal(m.type,19);
assert.deepEqual(decodeWebRtcSdp(m.payload),{sessionId:'sess',role:'host',sdp:'v=0\r\n'});
assert.equal(decodeWebRtcSdp(Uint8Array.from([...m.payload,0])),null);
const iceBytes=encodeWebRtcCandidate('sess','controller','0',-1,'ufrag','candidate:test'); const ice=decodeMessages(iceBytes)[0];assert.equal(ice.type,21);
assert.deepEqual(decodeWebRtcCandidate(ice.payload),{sessionId:'sess',role:'controller',sdpMid:'0',sdpMLineIndex:-1,ufrag:'ufrag',candidate:'candidate:test'});
assert.throws(()=>encodeWebRtcOffer('s','host','x'.repeat(65537)));
assert.throws(()=>encodeWebRtcCandidate('s','host','0',0,'u','x'.repeat(8193)));
console.log('PASS: JS V1+extended protocol fixtures, WebRTC round trips and bounds');

if(process.argv[2]) { assert.deepEqual(Buffer.from(offer),fs.readFileSync(path.join(process.argv[2],'offer.bin'))); assert.deepEqual(Buffer.from(iceBytes),fs.readFileSync(path.join(process.argv[2],'candidate.bin'))); console.log('PASS: byte-exact C++/JS WebRTC golden fixtures'); }
