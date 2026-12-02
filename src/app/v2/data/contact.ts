import { deleteApp, initializeApp } from 'firebase/app';
import { browserPopupRedirectResolver, connectAuthEmulator, GoogleAuthProvider, inMemoryPersistence, initializeAuth, signInWithPopup } from 'firebase/auth';
import { chooseNativeGoogleAccount, config, emulatorMode, readyAuth } from '../../firebase';
import { isNative } from '../../native';
import { demoItems, demoOnly } from '../../demo/store';
import { newId, useDoc, useList, write } from '../../db';
import { nowIso } from '../../clock';
import { apiBase } from '../../upload';
import type { Actor, ContactGuest, ContactReply, Profile } from '../../types';

export type ReplyAccount = { email: string; token: string };
export async function chooseReplyAccount(): Promise<ReplyAccount | null> {
  if (demoOnly()) return { email: 'guest@example.invalid', token: '' };
  const signed = (await readyAuth()).currentUser;
  if (signed?.email) return { email: signed.email, token: await signed.getIdToken() };
  // An optional address picker must not switch the application's real account or open registration.
  const secondary = initializeApp(config.firebase, 'contact-' + crypto.randomUUID());
  try {
    const auth = initializeAuth(secondary, { persistence: inMemoryPersistence, ...(isNative ? {} : { popupRedirectResolver: browserPopupRedirectResolver }) });
    if (emulatorMode) connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const user = isNative ? await chooseNativeGoogleAccount(auth) : (await signInWithPopup(auth, provider)).user;
    if (!user) return null;
    if (!user.email) throw new Error('לא התקבלה כתובת מייל. אפשר להקליד אותה.');
    return { email: user.email, token: await user.getIdToken() };
  } finally { await deleteApp(secondary); }
}

export async function sendFarmContact(id: string, subject: string, message: string, method: ContactGuest['method'], reply: string, token: string, accountUid = '') {
  if (demoOnly()) {
    const key = 'demo-contact-' + id;
    const createdAt = nowIso();
    const existing = [...demoItems('users'), ...demoItems('contact_people')];
    const customerNumber = 1 + existing.reduce((max, row) => Math.max(max, Number(row.customerNumber) || 0), 0);
    await write.batch([
      { op: 'set', col: 'contact_people', id: key, data: { accountUid, customerNumber, createdAt, method, reply, subject, message, ...(accountUid ? { inAppAccess: true } : {}) } },
      { op: 'set', col: 'notifications', id: key, data: { type: 'contact', title: subject, text: message, contactId: key, refId: key, link: '/manage/inbox/' + key, createdAt, handled: false, handledAt: null, handledBy: null } },
    ]);
    return;
  }
  const base = apiBase();
  if (!base) throw new Error('כדי לשלוח פנייה צריך חיבור לשרת החווה.');
  const response = await fetch(base + '/v1/contact', { method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ id, subject, message, method, reply }), signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(response.status === 429 ? 'התקבלו פניות רבות. אפשר לנסות שוב בעוד דקה.' : 'הפנייה לא אושרה. אפשר לנסות שוב.');
}

/** The signed-in sender's token, for "answer me in the app": the Worker links the inquiry to the verified account itself. */
export async function signedInToken(): Promise<string> {
  if (demoOnly()) return '';
  const user = (await readyAuth()).currentUser;
  if (!user) throw new Error('כדי לקבל מענה באפליקציה צריך להתחבר.');
  return user.getIdToken();
}
/** A manager answers an inquiry that belongs to a signed-in account (the rules refuse any other). */
export async function sendContactReply(actor: Actor, contact: ContactGuest, text: string) {
  const body = text.trim();
  if (!body) throw new Error('צריך לכתוב תשובה.');
  if (body.length > 1000) throw new Error('התשובה ארוכה מדי (עד 1000 תווים).');
  if (!contact.accountUid || !contact.inAppAccess) throw new Error('הפנייה הזאת לא קשורה לחשבון, אי אפשר לענות עליה באפליקציה.');
  await write.set('contact_replies', newId('contact_replies'), { contactId: contact.id, accountUid: contact.accountUid, text: body, by: actor, createdAt: nowIso() });
}
const byTime = <T extends { createdAt: string }>(a: T, b: T) => a.createdAt.localeCompare(b.createdAt);
/** Manager side: the answers to one inquiry, oldest first. */
export function useRepliesOf(contactId: string) {
  const r = useList<ContactReply>('contact_replies', { where: [['contactId', '==', contactId]] }, !!contactId);
  return { ...r, items: [...r.items].sort(byTime) };
}
/** Guest side: this account's linked inquiries and the answers to them (queried by the verified uid, as the rules require). */
export function useMyInquiries(uid: string) {
  const inq = useList<ContactGuest>('contact_people', { where: [['accountUid', '==', uid], ['inAppAccess', '==', true]] }, !!uid);
  const rep = useList<ContactReply>('contact_replies', { where: [['accountUid', '==', uid]] }, !!uid);
  const items = [...inq.items].sort((a, b) => -byTime(a, b));
  return { loading: inq.loading || rep.loading, items, repliesOf: (id: string) => rep.items.filter((x) => x.contactId === id).sort(byTime) };
}
export const useContactGuest = (id: string) => useDoc<ContactGuest>('contact_people/' + (id || '_'), !!id);
export const useContactGuests = () => useList<ContactGuest>('contact_people', { where: [['accountUid', '==', '']] });
/** Display projection for the manager directory. A correspondence record cannot sign in or acquire roles. */
export function directoryGuest(c: ContactGuest): Profile {
  return { uid: c.id, customerNumber: c.customerNumber ?? 0, displayName: 'אורח מפנייה', phone: c.method === 'phone' || c.method === 'whatsapp' ? c.reply : '',
    email: c.method === 'email' ? c.reply : '', role: 'guest', status: 'active', acceptedTermsAt: '', createdAt: c.createdAt, updatedAt: c.createdAt };
}
