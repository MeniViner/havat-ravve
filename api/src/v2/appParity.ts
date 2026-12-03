import { ApiError, invalid } from '../http';
import { activity, forbidden, fresh, isManager, isOwner, mustGet, nextUpdatedAt, nowIso } from '../core';
import { autoId } from '../util';
import { bool, def, en, opt, req, str, type Ctx } from '../writes';
import { IFU, eventFor } from './events';
import { readShoppingCategory } from './shoppingCategories';

function manager(c: Ctx) {
  if (!isManager(c.caller)) throw forbidden('manager access required');
}
const stale = (why: string) => new ApiError('STALE_WRITE', why);

def('contactInquiries.reply', 'notifications:write', 'מענה בפנייה שנשלחה מחשבון מזוהה', {
  contactId: req(), text: str(1000, 'התשובה', true, 1),
}, async (c) => {
  manager(c);
  const inquiry = await mustGet(c.fs, 'contact_people', c.input.contactId, c.tx, 'inquiry');
  if (!inquiry.data.accountUid || inquiry.data.inAppAccess !== true) throw invalid('contactId', 'no verified in-app recipient');
  const id = autoId();
  const reply = { contactId: inquiry.id, accountUid: inquiry.data.accountUid, text: c.input.text, by: c.me, createdAt: nowIso() };
  return { writes: [c.fs.create('contact_replies', id, reply)], refs: [{ col: 'contact_replies', id }], status: 201 };
});

def('teamLinks.create', 'people:write', 'יצירת קישור חד־פעמי לצוות', {
  role: en(['staff', 'manager', 'owner'], 'התפקיד שיוענק למשתמש', true),
  phone: str(25, 'טלפון לתצוגה', true, 9), name: str(80, 'שם לתצוגה'),
}, async (c) => {
  manager(c);
  if (c.input.role !== 'staff' && !isOwner(c.caller)) throw forbidden('only owners can invite managers and owners');
  const code = 't-' + crypto.randomUUID().replaceAll('-', '').slice(0, 22);
  const expiresMs = Date.now() + 14 * 86400000;
  const data = { code, role: c.input.role, phone: c.input.phone, name: c.input.name || '', active: true, expiresMs,
    usedBy: null, usedAt: null, createdBy: c.me, createdAt: nowIso() };
  return { writes: [c.fs.create('team_links', code, data), activity(c.fs, c.me, 'user', c.me.uid, 'invited', 'קישור הזמנה')],
    refs: [], status: 201, data: { code, url: 'https://havat-ravve.web.app/app/login?k=' + code, expiresMs } };
});

def('teamLinks.cancel', 'people:write', 'ביטול קישור הצטרפות שטרם נוצל', { code: req() }, async (c) => {
  manager(c);
  const link = await mustGet(c.fs, 'team_links', c.input.code, c.tx, 'team link');
  if (link.data.usedBy) throw stale('this link has already been used');
  return { writes: [c.fs.remove('team_links', link.id, link.updateTime), activity(c.fs, c.me, 'user', c.me.uid, 'cancelled', 'קישור הזמנה')], refs: [], data: { cancelled: true } };
});

def('eventShopping.create', 'events:write', 'הוספת פריט לרשימת הקניות של אירוע', {
  eventId: req(), title: str(200, 'שם הפריט', true, 1), qty: str(80, 'כמות'), category: str(120, 'קטגוריה'),
}, async (c) => {
  manager(c);
  const event = await eventFor(c, c.input.eventId), col = 'events/' + event.id + '/shopping';
  const category = await readShoppingCategory(c.fs, c.input.category, c.tx), id = autoId(), at = nowIso();
  const item = { title: c.input.title, qty: c.input.qty || '', category, bought: false, boughtBy: null, boughtAt: null, createdBy: c.me, createdAt: at, updatedAt: at };
  return { writes: [c.fs.create(col, id, item)], refs: [{ col, id }], status: 201 };
});

def('eventShopping.setBought', 'events:write', 'עדכון קנייה באירוע ופריט תואם ברשימה הרגילה', {
  eventId: req(), itemId: req(), bought: { type: 'bool', required: true }, regularItemId: opt(), ifUpdatedAt: IFU,
}, async (c) => {
  manager(c);
  const event = await eventFor(c, c.input.eventId), col = 'events/' + event.id + '/shopping';
  const item = await mustGet(c.fs, col, c.input.itemId, c.tx, 'event shopping item');
  fresh(item, c.input.ifUpdatedAt);
  const d = item.data, bought = c.input.bought, requested = c.input.regularItemId;
  if (requested && !bought) throw invalid('regularItemId', 'omit on undo');
  if (bought === d.bought) {
    if (requested && requested !== d.linkedItemId) throw stale('event purchase already linked differently');
    return { writes: [], refs: [{ col, id: item.id }] };
  }
  const at = nextUpdatedAt(d.updatedAt);
  const purchase = { bought, boughtBy: bought ? c.me : null, boughtAt: bought ? at : null, updatedAt: at };
  const linked = bought ? requested : d.linkedItemId;
  const regular = linked ? await c.fs.get('shopping', linked, c.tx) : null;
  const writes = [];
  if (bought && requested && (!regular || regular.data.bought || regular.data.title !== d.title)) throw stale('ordinary item changed');
  if (regular && (bought || (regular.data.bought && regular.data.boughtAt === d.linkedAt &&
      (regular.data.boughtBy as {uid?: string})?.uid === (d.boughtBy as {uid?: string})?.uid))) {
    writes.push(c.fs.patch('shopping', regular.id, { ...purchase, expireAt: bought ? new Date(Date.parse(at) + 86400000).toISOString() : null }, regular.updateTime));
  }
  writes.push(c.fs.patch(col, item.id, { ...purchase, linkedItemId: requested || null, linkedAt: requested ? at : null }, item.updateTime));
  return { writes, refs: [{ col, id: item.id, expected: { bought } }] };
});

def('vendorRequests.take', 'vendors:take', 'לקיחת בקשת דוכן לטיפול או שחרורה', {
  eventId: req(), requestId: req(), release: bool('שחרור הבקשה'),
}, async (c) => {
  const col = 'events/' + c.input.eventId + '/vendor_requests';
  const request = await mustGet(c.fs, col, c.input.requestId, c.tx, 'vendor request');
  if (request.data.closedAt) throw stale('request is closed');
  if (c.input.release && (request.data.takenBy as {uid?: string})?.uid !== c.me.uid && !isManager(c.caller))
    throw forbidden('only the handler or a manager can release this request');
  const patch = { takenBy: c.input.release ? null : c.me, takenAt: c.input.release ? null : nowIso() };
  return { writes: [c.fs.patch(col, request.id, patch, request.updateTime)], refs: [{ col, id: request.id }] };
});
