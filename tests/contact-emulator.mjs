// Run under the Firestore emulator. This exercises the actual Worker + database against a dedicated synthetic project.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
const emulator = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(emulator || '')) throw Error('Local Firestore emulator required.');
await build({ stdin: { contents:"export {handleContact} from './api/src/contact'; export {default as gateway} from './api/src/index';", resolveDir:process.cwd(), loader:'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: '.build/contact-worker-test.mjs' });
const { handleContact, gateway } = await import('../.build/contact-worker-test.mjs');
const env = { FIRESTORE_EMULATOR_HOST: emulator, FIRESTORE_PROJECT_ID: 'demo-contact-check' };
const origin = 'http://localhost:5197';
const base = 'http://' + emulator + '/v1/projects/demo-contact-check/databases/(default)/documents/';
const admin = { headers: { authorization: 'Bearer owner' } };
const read = (path) => fetch(base + path, admin).then((r) => r.json());
const send = (body, headers = {}, settings = env) => handleContact(new Request('http://localhost/v1/contact', { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }), settings);
const data = { id: randomUUID(), subject: 'פניית בדיקה', message: 'הודעה בדויה', method: 'email', reply: 'qa@example.invalid' };
assert.equal((await send(data, { origin: 'https://example.invalid' })).status, 403);
const native = new Request('http://localhost/v1/contact', { method:'OPTIONS', headers:{ origin:'https://localhost' } });
assert.equal((await handleContact(native, {})).headers.get('access-control-allow-origin'), 'https://localhost');
for (const name of ['event-reminders','visit-notices']) {
  const path = 'http://localhost/v1/' + name;
  const allowed = await gateway.fetch(new Request(path, { method:'OPTIONS', headers:{ origin:'https://localhost' } }), {});
  assert.equal(allowed.status,204);
  assert.equal(allowed.headers.get('access-control-allow-origin'),'https://localhost');
  assert.equal((await gateway.fetch(new Request(path, {method:'POST', headers:{origin:'https://localhost'}, body:'{}'}), {})).status,401);
  assert.equal((await gateway.fetch(new Request(path, {method:'OPTIONS', headers:{origin:'https://foreign.invalid'}}), {})).status,403);
}
assert.equal((await send({ ...data, role: 'owner' })).status, 400);
assert.equal((await send({ ...data, reply: 'invalid' })).status, 400);
assert.equal((await send('א'.repeat(4500))).status, 413); // actual bytes, even without Content-Length
assert.equal((await send(data, {}, { ...env, AUTH_LIMITER: { limit: async () => ({ success: false }) } })).status, 429);
const before = Number((await read('counters/users')).fields?.value?.integerValue || 0);
assert.equal((await send(data)).status, 204);
assert.equal((await send(data)).status, 204);
const person = (await read('contact_people/contact-' + data.id)).fields;
const notification = (await read('notifications/contact-' + data.id)).fields;
assert.equal(person.accountUid.stringValue, '');
assert.equal(person.reply.stringValue, data.reply);
assert.equal(notification.refId.stringValue, 'contact-' + data.id);
assert.equal(Number((await read('counters/users')).fields.value.integerValue), before + 1);
const second = { ...data, id: randomUUID() };
assert.equal((await send(second)).status, 204);
assert.equal(Number((await read('counters/users')).fields.value.integerValue), before + 2); // same typed address never merges strangers
assert.equal((await send({ ...data, id: randomUUID(), method: 'phone', reply: '050-000-0011' })).status, 204);
assert.equal((await send(data, { authorization: 'Bearer invalid-test-token' })).status, 401);
// WhatsApp as a reply choice: same number rules as phone, stored as chosen, no account link
const wa = { ...data, id: randomUUID(), method: 'whatsapp', reply: '050-000-0012' };
assert.equal((await send({ ...wa, reply: 'abc' })).status, 400);
assert.equal((await send({ ...wa, reply: '123' })).status, 400);
assert.equal((await send(wa)).status, 204);
const waStored = (await read('contact_people/contact-' + wa.id)).fields;
assert.equal(waStored.method.stringValue, 'whatsapp'); assert.equal(waStored.reply.stringValue, '050-000-0012'); assert.equal(waStored.accountUid.stringValue, ''); assert.equal(waStored.inAppAccess, undefined);
assert.equal((await send({ ...data, id: randomUUID(), method: 'sms', reply: '050-000-0012' })).status, 400);
// "answer me in the app": only the verified signed-in account itself, never anonymous
const app = { ...data, id: randomUUID(), method: 'app', reply: '' };
assert.equal((await send(app)).status, 401);
assert.equal((await send({ ...app, id: randomUUID(), reply: 'x@example.invalid' })).status, 400);
assert.equal((await read('contact_people/contact-' + app.id)).fields, undefined);
const stored = (await read('contact_people/contact-' + data.id)).fields;
assert.equal(stored.subject.stringValue, data.subject);
assert.equal(stored.message.stringValue, data.message);
// a verified Google token for an active account links the inquiry to that account without a customer number
const seed = (uid, status) => fetch(base + 'users/' + uid, { method: 'PATCH', headers: admin.headers, body: JSON.stringify({ fields: { status: { stringValue: status }, role: { stringValue: 'guest' } } }) });
await seed('acct1', 'active'); await seed('blk1', 'blocked');
const tokenFor = (uid, extra = {}) => { const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); const now = Math.floor(Date.now() / 1000);
  return enc({ alg: 'none', typ: 'JWT' }) + '.' + enc({ sub: uid, aud: 'demo-contact-check', iss: 'https://securetoken.google.com/demo-contact-check', iat: now - 5, exp: now + 3600, email: uid + '@example.invalid', email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...extra }) + '.'; };
const authEnv = { ...env, FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' };
const counterBefore = Number((await read('counters/users')).fields.value.integerValue);
assert.equal((await send(app, { authorization: 'Bearer ' + tokenFor('acct1') }, authEnv)).status, 204);
const linked = (await read('contact_people/contact-' + app.id)).fields;
assert.equal(linked.accountUid.stringValue, 'acct1');
assert.equal(linked.method.stringValue, 'app');
assert.equal(linked.customerNumber, undefined);
assert.equal(linked.inAppAccess.booleanValue, true);
assert.equal(stored.inAppAccess, undefined); // an anonymous inquiry never gets the in-app marker
assert.equal(Number((await read('counters/users')).fields.value.integerValue), counterBefore);
assert.equal((await send({ ...app, id: randomUUID() }, { authorization: 'Bearer ' + tokenFor('blk1') }, authEnv)).status, 401); // blocked account
assert.equal((await send({ ...app, id: randomUUID() }, { authorization: 'Bearer ' + tokenFor('nobody') }, authEnv)).status, 401); // no profile
assert.equal((await send({ ...app, id: randomUUID() }, { authorization: 'Bearer ' + tokenFor('acct1', { email_verified: false }) }, authEnv)).status, 401);
// a signed-in sender who prefers phone or WhatsApp is still linked, so the in-app thread is available; the preference stays a label
for (const method of ['phone', 'whatsapp', 'email']) {
  const pref = { ...data, id: randomUUID(), method, reply: method === 'email' ? 'typed@example.invalid' : '050-000-0013' };
  assert.equal((await send(pref, { authorization: 'Bearer ' + tokenFor('acct1') }, authEnv)).status, 204);
  const f = (await read('contact_people/contact-' + pref.id)).fields;
  assert.equal(f.accountUid.stringValue, 'acct1'); assert.equal(f.method.stringValue, method); assert.equal(f.reply.stringValue, pref.reply); assert.equal(f.inAppAccess.booleanValue, true); assert.equal(f.customerNumber, undefined);
}
// blocked or profile-less accounts with a non-app preference stay anonymous (and never get the marker)
const anon = { ...data, id: randomUUID(), method: 'phone', reply: '050-000-0014' };
assert.equal((await send(anon, { authorization: 'Bearer ' + tokenFor('blk1') }, authEnv)).status, 204);
const af = (await read('contact_people/contact-' + anon.id)).fields; assert.equal(af.accountUid.stringValue, ''); assert.equal(af.inAppAccess, undefined);
console.log('PASS public farm contact, bounded body, origins, retry, rate limiting and separate guest identities');
