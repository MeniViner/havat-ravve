// On-site answers to farm inquiries: who may read and write contact_people / contact_replies. Emulator only, synthetic ids.
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
require('firebase/compat/firestore');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where, setLogLevel } = require('firebase/firestore');
setLogLevel('silent');
if (!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw Error('A local Firestore emulator is required');
const env = await initializeTestEnvironment({ projectId: 'demo-contact-replies', firestore: { rules: await readFile('firestore.rules', 'utf8') } });
await env.clearFirestore();
const now = new Date().toISOString();
const ctx = (uid) => env.authenticatedContext(uid, { email: uid + '@example.invalid', email_verified: true, firebase: { sign_in_provider: 'google.com' } }).firestore();
const profile = (uid, role, status = 'active') => ({ uid, displayName: uid, email: uid + '@example.invalid', phone: '0500000000', role, status, customerNumber: 3, fields: {}, acceptedTermsAt: now, createdAt: now, updatedAt: now });
const mgr = ctx('m'), owner = ctx('g'), other = ctx('h'), blocked = ctx('b');
const person = (accountUid, extra = {}) => ({ accountUid, customerNumber: 7, method: accountUid ? 'app' : 'email', reply: accountUid ? '' : 'x@example.invalid', createdAt: now, subject: 'נושא', message: 'הודעה', ...(accountUid ? { inAppAccess: true } : {}), ...extra });
const oldLinked = { accountUid: 'g', method: 'email', reply: 'g@example.invalid', createdAt: now }; // linked by the earlier email-match flow: no inAppAccess marker
const reply = (contactId, accountUid, extra = {}) => ({ contactId, accountUid, text: 'תשובה', by: { uid: 'm', name: 'm' }, createdAt: now, ...extra });
try {
  await env.withSecurityRulesDisabled(async (c) => {
    const a = c.firestore();
    await Promise.all(Object.entries({ m: 'manager', g: 'guest', h: 'guest' }).map(([id, role]) => setDoc(doc(a, 'users/' + id), profile(id, role))));
    await setDoc(doc(a, 'users/b'), profile('b', 'guest', 'blocked'));
    await setDoc(doc(a, 'contact_people/linked'), person('g'));
    await setDoc(doc(a, 'contact_people/anon'), person(''));
    await setDoc(doc(a, 'contact_people/old'), oldLinked);
    await setDoc(doc(a, 'contact_people/falseflag'), person('g', { inAppAccess: false }));
    await setDoc(doc(a, 'contact_replies/rold'), reply('old', 'g'));
    await setDoc(doc(a, 'notifications/linked'), { type: 'contact', title: 'נושא', text: 'הודעה', contactId: 'linked', refId: 'g', link: '/manage/inbox/linked', createdAt: now, handled: true, handledBy: { uid: 'm', name: 'm' }, handledAt: now });
    await setDoc(doc(a, 'contact_replies/r1'), reply('linked', 'g'));
  });
  // reading inquiries: managers all, an account only its own linked ones, never anonymous or older records
  await assertSucceeds(getDoc(doc(mgr, 'contact_people/anon')));
  await assertSucceeds(getDoc(doc(owner, 'contact_people/linked')));
  await assertFails(getDoc(doc(other, 'contact_people/linked')));
  await assertFails(getDoc(doc(owner, 'contact_people/anon')));
  await assertFails(getDoc(doc(blocked, 'contact_people/linked')));
  
  await assertFails(getDocs(collection(owner, 'contact_people')));
  await assertFails(getDocs(query(collection(owner, 'contact_people'), where('accountUid', '==', ''))));
  // what the linked account does NOT get: the managers' notification (handled state, who handled it) and everything of other senders
  await assertFails(getDoc(doc(owner, 'notifications/linked')));
  await assertFails(getDocs(query(collection(owner, 'notifications'), where('refId', '==', 'g'))));
  await assertFails(getDocs(query(collection(owner, 'contact_people'), where('accountUid', 'in', ['g', 'h']))));
  await assertFails(getDocs(query(collection(owner, 'contact_people'), where('customerNumber', '==', 7))));
  // older email-linked inquiries (no marker) and unmarked/false ones do not silently become readable, even by their own account
  await assertFails(getDoc(doc(owner, 'contact_people/old')));
  await assertFails(getDoc(doc(owner, 'contact_people/falseflag')));
  await assertSucceeds(getDoc(doc(mgr, 'contact_people/old')));
  await assertFails(getDocs(query(collection(owner, 'contact_people'), where('accountUid', '==', 'g'))));
  await assertSucceeds(getDocs(query(collection(owner, 'contact_people'), where('accountUid', '==', 'g'), where('inAppAccess', '==', true))));
  await assertFails(getDocs(query(collection(other, 'contact_people'), where('accountUid', '==', 'g'), where('inAppAccess', '==', true))));
  await assertFails(setDoc(doc(mgr, 'contact_replies/toold'), reply('old', 'g'))); // managers cannot add in-app answers to an old linked record
  await assertFails(setDoc(doc(mgr, 'contact_replies/tofalse'), reply('falseflag', 'g')));
  // reading answers
  await assertSucceeds(getDoc(doc(owner, 'contact_replies/r1')));
  await assertSucceeds(getDoc(doc(mgr, 'contact_replies/r1')));
  await assertFails(getDoc(doc(other, 'contact_replies/r1')));
  await assertSucceeds(getDocs(query(collection(owner, 'contact_replies'), where('accountUid', '==', 'g'))));
  await assertFails(getDocs(query(collection(other, 'contact_replies'), where('accountUid', '==', 'g'))));
  // writing answers: managers only, own name, only for a linked inquiry, bounded text, no edits
  await assertSucceeds(setDoc(doc(mgr, 'contact_replies/ok'), reply('linked', 'g')));
  await assertFails(setDoc(doc(owner, 'contact_replies/g1'), reply('linked', 'g', { by: { uid: 'g', name: 'g' } })));
  await assertFails(setDoc(doc(other, 'contact_replies/h1'), reply('linked', 'g', { by: { uid: 'h', name: 'h' } })));
  await assertFails(setDoc(doc(mgr, 'contact_replies/anon'), reply('anon', '')));
  await assertFails(setDoc(doc(mgr, 'contact_replies/wrong'), reply('linked', 'h')));
  await assertFails(setDoc(doc(mgr, 'contact_replies/ghost'), reply('missing', 'g')));
  await assertFails(setDoc(doc(mgr, 'contact_replies/spoof'), reply('linked', 'g', { by: { uid: 'g', name: 'g' } })));
  await assertFails(setDoc(doc(mgr, 'contact_replies/long'), reply('linked', 'g', { text: 'א'.repeat(1001) })));
  await assertFails(setDoc(doc(mgr, 'contact_replies/empty'), reply('linked', 'g', { text: '' })));
  await assertFails(setDoc(doc(mgr, 'contact_replies/extra'), reply('linked', 'g', { role: 'owner' })));
  await assertFails(updateDoc(doc(mgr, 'contact_replies/r1'), { text: 'x' }));
  await assertFails(deleteDoc(doc(owner, 'contact_replies/r1')));
  // an account cannot write or alter inquiries itself
  await assertFails(setDoc(doc(owner, 'contact_people/forged'), person('g')));
  await assertFails(updateDoc(doc(owner, 'contact_people/linked'), { accountUid: 'h' }));
  await assertFails(updateDoc(doc(mgr, 'contact_people/anon'), { accountUid: 'g' }));
  console.log('PASS contact answers: own-account reads, manager-only writes, anonymous and older inquiries stay private');
} finally { await env.cleanup(); }
