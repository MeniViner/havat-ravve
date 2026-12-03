import type { Param } from './catalog';
import { activity, forbidden, idempotent, mustGet, nextUpdatedAt, nowIso } from './core';
import { type Doc, type Env, type Firestore, type Write, enc } from './firestore';
import { ApiError, invalid } from './http';
import { verifyIdToken } from './idtoken';
import { notifyWrites } from './notify';
import { editOwnProfile, profileFields } from './profileEdit';
import { autoId, validate } from './util';
import { en, opt, req, str } from './writes';

const labels = { power: 'החשמל נפל', help: 'צריך עזרה בדוכן', supply: 'נגמר לי משהו', other: 'משהו אחר', water: 'צריך מים' };
const spec = {
  '/v1/account/profile': profileFields,
  '/v1/team-links/claim': { code: req() },
  '/v1/account/push-device': { deviceId: req(), action: en(['register', 'refresh', 'remove'], 'פעולה', true), token: str(4096), previousToken: str(4096) },
  '/v1/vendor-requests': { eventId: req(), kind: en(Object.keys(labels), 'סוג הבקשה', true), text: str(200) },
  '/v1/vendor-requests/close': { eventId: req(), requestId: req() },
  '/v1/account/inquiries': { after: opt() },
  '/v1/account/replies': { after: opt() },
} satisfies Record<string, Record<string, Param>>;
export const accountPath = (path: string): path is keyof typeof spec => Object.hasOwn(spec, path);
const listPath = (path: string) => path === '/v1/account/inquiries' || path === '/v1/account/replies';
export const accountCatalog = Object.entries(spec).map(([path, fields]) => ({ path, method: listPath(path) ? 'GET' : 'POST',
  auth: 'verified Google Firebase ID token, active account', ...(listPath(path) ? { params: fields } : { body: fields, idempotency: 'Idempotency-Key UUID required' }) }));

function pushChange(profile: Doc, input: Record<string, unknown>) {
  const { deviceId, action, token, previousToken } = input;
  if (String(deviceId).length > 128) throw invalid('deviceId', 'device identifier is too long');
  const validToken = (v: unknown) => typeof v === 'string' && v.length >= 20 && /^[\x21-\x7e]+$/.test(v);
  if (action !== 'remove' && !validToken(token)) throw invalid('token', 'valid FCM token required');
  if (action === 'refresh' && !validToken(previousToken)) throw invalid('previousToken', 'previous FCM token required');
  if (action === 'remove' && (token || previousToken)) throw invalid('token', 'omit tokens for removal');
  const prefs = (profile.data.push || {}) as { devices?: Record<string, unknown>[]; enabled?: boolean };
  const existing = prefs.devices || [];
  const mine = existing.find(d => d.id === deviceId);
  if (action === 'refresh' && (!prefs.enabled || mine?.kind !== 'android-fcm' || mine.token !== previousToken))
    throw new ApiError('STALE_WRITE', 'device registration has changed');
  const at = nowIso(), others = existing.filter(d => d.id !== deviceId);
  const devices = action === 'remove' ? others : [...others, { id: deviceId, kind: 'android-fcm', token, ua: 'Android · app', createdAt: mine?.createdAt || at }].slice(-6);
  return { ...prefs, devices, enabled: action === 'remove' ? !!prefs.enabled && devices.length > 0 : true, updatedAt: at };
}

export async function accountRoute(req: Request, env: Env, fs: Firestore, path: keyof typeof spec, raw: Record<string, unknown>) {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) throw new ApiError('UNAUTHENTICATED', 'Google sign-in required');
  const { uid } = await verifyIdToken(auth.slice(7), env, true);
  if (env.AUTH_LIMITER && !(await env.AUTH_LIMITER.limit({key: 'account-user:' + uid})).success)
    throw new ApiError('RATE_LIMITED', 'too many account requests');
  const input = validate(spec[path], raw);
  const current = await fs.get('users', uid);
  if (current?.data.status !== 'active') throw forbidden('active account required');
  if (listPath(path)) {
    const col = path.endsWith('/replies') ? 'contact_replies' : 'contact_people';
    const rows = await fs.query({ from: [{ collectionId: col }], where: { fieldFilter: {field: {fieldPath: 'accountUid'}, op: 'EQUAL', value: enc(uid)} },
      orderBy: [{field: {fieldPath: '__name__'}, direction: 'ASCENDING'}], limit: 51,
      ...(input.after ? {startAt: {values: [{referenceValue: fs.name(col, String(input.after))}], before: false}} : {}) });
    const page = rows.slice(0, 50);
    return { items: page.filter(r => col === 'contact_replies' || r.data.inAppAccess === true).map(r => ({ ...r.data, id: r.id })),
      after: rows.length > 50 ? page[49].id : null };
  }
  const result = await idempotent(fs, { credentialId: 'firebase-session', actor: { id: uid } }, path, req.headers.get('idempotency-key'), input, async tx => {
    const profile = await mustGet(fs, 'users', uid, tx, 'account');
    if (profile.data.status !== 'active') throw forbidden('active account required');
    const by = { uid, name: String(profile.data.displayName || '').slice(0, 80) };
    if (path === '/v1/account/profile') return editOwnProfile(fs, profile, tx, input);
    if (path === '/v1/team-links/claim') {
      const code = String(input.code);
      if (!/^t-[a-z0-9]{12,30}$/.test(code)) throw invalid('code', 'invalid link');
      if (profile.data.role !== 'guest') throw forbidden('only a registered guest can claim a team link');
      const link = await mustGet(fs, 'team_links', code, tx, 'team link');
      const role = String(link.data.role);
      if (!['staff','manager','owner'].includes(role) || !link.data.active || link.data.usedBy || !(Number(link.data.expiresMs) > Date.now()))
        throw new ApiError('STALE_WRITE', 'team link is unavailable');
      const at = nowIso();
      return { writes: [fs.patch('users', uid, { role, teamLink: code, updatedAt: at }, profile.updateTime),
        fs.patch('team_links', code, { active: false, usedBy: uid, usedAt: at }, link.updateTime), activity(fs, by, 'user', uid, 'joined', 'הצטרפות לצוות')], data: { role } };
    }
    if (path === '/v1/account/push-device') {
      const push = pushChange(profile, input);
      return { writes: [fs.patch('users', uid, { push, updatedAt: nextUpdatedAt(profile.data.updatedAt) }, profile.updateTime),
        fs.create('account_activity', autoId(), {uid, action:'push_changed', at:nowIso()})], data: { enabled: push.enabled } };
    }
    const eventId = String(input.eventId), vendorId = String(profile.data.vendorId || '');
    if (profile.data.role !== 'vendor' || !vendorId) throw forbidden('a vendor profile is required');
    const col = 'events/' + eventId + '/vendor_requests';
    if (path === '/v1/vendor-requests/close') {
      const r = await mustGet(fs, col, String(input.requestId), tx, 'vendor request');
      if (r.data.vendorId !== vendorId) throw forbidden('request belongs to a different stall');
      if (r.data.closedAt) throw new ApiError('STALE_WRITE', 'request already closed');
      return { writes: [fs.patch(col, r.id, { closedBy: by, closedAt: nowIso() }, r.updateTime),
        activity(fs, by, 'event', r.id, 'closed', 'בקשה מדוכן', { eventId })], data: { requestId: r.id } };
    }
    const stall = await fs.get('events/' + eventId + '/vendors', vendorId, tx);
    if (stall?.data.status !== 'confirmed') throw forbidden('a confirmed stall is required for this event');
    const vendor = await mustGet(fs, 'vendors', vendorId, tx, 'vendor');
    const info = await fs.get('events/' + eventId + '/vendor_info', 'main', tx);
    const kind = input.kind as keyof typeof labels, text = String(input.text || labels[kind]), id = autoId();
    const vendorName = String(vendor.data.name || '').slice(0, 200);
    const recipients = [...(info?.data.managerUids || []) as string[], (info?.data.contact as {uid?:string})?.uid, (stall.data.invitedBy as {uid?:string})?.uid].filter((v): v is string => !!v);
    const writes: Write[] = [fs.create(col, id, { id, eventId, vendorId, vendorName, kind, text, by, createdAt: nowIso(), takenBy: null, closedAt: null, closedBy: null }),
      activity(fs, by, 'event', id, 'created', 'בקשה מדוכן', { eventId }), ...notifyWrites(fs, [...new Set(recipients)], { kind: 'vendor', title: vendorName + ': ' + text,
        sub: by.name, link: '/manage/events/' + eventId + '/vendors/today', refId: id, by })];
    return { writes, data: { requestId: id } };
  }, async d => d);
  return result.data;
}
