// Account deletion removes that account's linked inquiries, their notifications and the managers' answers, and nothing of another account. Firestore emulator only.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const emulator = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(emulator || '')) throw Error('Local Firestore emulator required.');
await build({ stdin: { contents: "export {runAccountDeletions} from './api/src/accounts';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: '.build/accounts-test.mjs' });
const { runAccountDeletions } = await import('../.build/accounts-test.mjs');
const project = 'demo-contact-cleanup';
const env = { FIRESTORE_EMULATOR_HOST: emulator, FIRESTORE_PROJECT_ID: project, FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099', FETCH: (url, init) => String(url?.url || url).includes('identitytoolkit') ? Promise.resolve(new Response('{}', { status: 200 })) : fetch(url, init) };
const base = 'http://' + emulator + '/v1/projects/' + project + '/databases/(default)/documents/';
const h = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const str = (v) => ({ stringValue: v });
const put = (path, fields) => fetch(base + path, { method: 'PATCH', headers: h, body: JSON.stringify({ fields }) }).then((r) => assert.ok(r.ok, path));
const exists = async (path) => (await fetch(base + path, { headers: h })).status === 200;
const old = new Date(Date.now() - 40 * 86400000).toISOString();
for (const u of ['gone', 'stays']) {
  await put('users/' + u, { status: str('active'), role: str('guest'), displayName: str(u) });
  await put('contact_people/c-' + u, { accountUid: str(u), method: str('app'), reply: str(''), subject: str('נושא'), message: str('הודעה') });
  await put('notifications/c-' + u, { type: str('contact'), title: str('נושא') });
  await put('contact_replies/r1-' + u, { contactId: str('c-' + u), accountUid: str(u), text: str('תשובה') });
  await put('contact_replies/r2-' + u, { contactId: str('c-' + u), accountUid: str(u), text: str('עוד תשובה') });
}
await put('contact_people/anon', { accountUid: str(''), method: str('email'), reply: str('x@example.invalid') });
await put('account_deletions/gone', { uid: str('gone'), requestedAt: { timestampValue: old } });
const stats = await runAccountDeletions(env);
assert.equal(stats.deleted, 1);
for (const p of ['contact_people/c-gone', 'notifications/c-gone', 'contact_replies/r1-gone', 'contact_replies/r2-gone', 'users/gone']) assert.equal(await exists(p), false, p + ' removed');
for (const p of ['contact_people/c-stays', 'notifications/c-stays', 'contact_replies/r1-stays', 'contact_replies/r2-stays', 'users/stays', 'contact_people/anon']) assert.equal(await exists(p), true, p + ' kept');
console.log('PASS account deletion removes that account\'s inquiries, notifications and answers only');
