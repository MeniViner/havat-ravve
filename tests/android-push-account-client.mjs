import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { persistAndroidPushDevice } from '../src/app/native-push-device.ts';

const requests = [];
let status = 200;
globalThis.fetch = async (url, init) => {
  requests.push({url, ...init});
  return new Response(null, {status});
};
const auth = randomUUID(), old = randomUUID(), next = randomUUID(), host = 'https://api.example.test';
await persistAndroidPushDevice(host, auth, 'phone', old);
await persistAndroidPushDevice(host, auth, 'phone', next, old);
await persistAndroidPushDevice(host, auth, 'phone');
assert.deepEqual(requests.map(r=>JSON.parse(r.body)), [
  {deviceId:'phone',action:'register',token:old}, {deviceId:'phone',action:'refresh',token:next,previousToken:old}, {deviceId:'phone',action:'remove'},
]);
for (const r of requests) {
  assert.equal(r.url,host+'/v1/account/push-device'); assert.equal(r.method,'POST');
  assert.equal(r.credentials,'omit'); assert.equal(r.redirect,'error'); assert.equal(r.headers.authorization,'Bearer '+auth);
}
assert.equal(new Set(requests.map(r=>r.headers['idempotency-key'])).size,3);
status = 409; await persistAndroidPushDevice(host, auth, 'phone', next, old);
status = 401; await assert.rejects(persistAndroidPushDevice(host, auth, 'phone', old));
console.log('PASS Android account registration request, conditional refresh, removal and refused authorization');
