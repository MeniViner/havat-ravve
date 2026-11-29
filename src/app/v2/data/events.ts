import { assignmentKey, cleanStationLocation, emptyRegistry, stationCollection, stationLocationLabel, stationRegistryId, stationWritable, type StationLocation, type StationRegistry } from '../../../../shared/work-stations';
import { eventMillis } from '../screens/events/logic';
// Events area data: listeners and writes for M3-M7, N9-N12, V3-V5. Everything goes through db.ts (offline-first writes,
// transact for read-modify-write) and reuses the shared helpers in data.ts so the guest app and site keep reading the same fields.
// New, optional fields (see docs/redesign-data/events.md): products.unit, tickets.reminderSentAt, tabs.reminderSentAt / claimedAt,
// files.mime / size, events/{id}/staffing/{station}.
import { useEffect, useMemo, useState } from 'react';
import { useList, useDoc, write, transact, readOnce, newId, ConflictError, serverNow } from '../../db';
import { nowIso, nowMs } from '../../clock';
import { activityOp, logActivity } from '../../activity';
import {
  contactPhoneOk, setOrderPayment, setTabStatus, handleNotificationsFor, randomSecret, saveEvent, deleteEvent, upsertCalendarRef, deleteCalendarRef, type EventInput,
} from '../../data';
import { eventCalendarFields } from '../../calendarRef';
import { notify } from './notify';
import { dayName, ddmm } from '../format';
import type { Actor, AppNotification, CalendarItem, FarmEvent, PaymentStatus, Product, Staffing, Tab, Task, Ticket } from '../../types';
import { hoursText, type EventDebt } from '../screens/events/logic';

// ---------- listeners ----------
const none = <T,>() => ({ items: [] as T[], loading: false, error: '' });
export const useTicketsIn = (ids: string[], enabled = true) => {
  const key = ids.slice(0, 30);
  const r = useList<Ticket>('tickets', { where: [['eventId', 'in', key]] }, enabled && key.length > 0);
  return key.length ? r : none<Ticket>();
};
export const useTabsIn = (ids: string[], enabled = true) => {
  const key = ids.slice(0, 30);
  const r = useList<Tab>('tabs', { where: [['eventId', 'in', key]] }, enabled && key.length > 0);
  return key.length ? r : none<Tab>();
};
export const useEventTasks = (eventId: string, enabled = true) => useList<Task>('tasks', { where: [['eventId', '==', eventId]] }, enabled && !!eventId);
export const useStaffing = (eventId: string, enabled = true) => useList<Staffing>(`events/${eventId || '_'}/staffing`, {}, enabled && !!eventId);
/** Presence entries of one day (V4 "פנויים באותו יום"). */
export function usePresenceOn(dateKey: string, enabled = true) {
  const r = useList<CalendarItem>('calendar', { where: [['date', '==', dateKey]] }, enabled && !!dateKey);
  return useMemo(() => r.items.filter((c) => c.kind === 'presence'), [r.items]);
}
export type EventFileV2 = { id: string; name: string; url: string; kind: 'doc' | 'image'; by: Actor; at: string; mime?: string; size?: number };
export const useFiles = (eventId: string, enabled = true) => useList<EventFileV2>(`events/${eventId || '_'}/files`, {}, enabled && !!eventId);
export type ProductV2 = Product & { unit?: string };

// ---------- event ----------
/** Saves the event (data.ts saveEvent: activity log and publishedAt) and keeps the calendar entry in step. */
export async function saveEventV2(actor: Actor, data: EventInput, existing?: FarmEvent): Promise<string> {
  const id = await saveEvent(actor, data, existing);
  if (data.published) await upsertCalendarRef(actor, 'event', id, eventCalendarFields(data)); else await deleteCalendarRef('event', id);
  return id;
}
export async function deleteEventV2(actor: Actor, e: FarmEvent) {
  await deleteEvent(actor, e);
  await deleteCalendarRef('event', e.id);
}

/** M5: deletes an order outright (every ticket of it) and its inbox items. Unlike "ביטול ההזמנה" nothing of it stays. */
export async function deleteOrder(actor: Actor, tickets: Ticket[], open: AppNotification[]) {
  const t = tickets[0];
  if (!t) return;
  await write.batch([
    ...tickets.map((x) => ({ op: 'remove' as const, col: 'tickets', id: x.id })),
    ...open.filter((n) => n.refId === t.orderId).map((n) => ({ op: 'remove' as const, col: 'notifications', id: n.id })),
  ]);
  logActivity(actor, 'ticket', t.orderId, 'deleted', `${t.ownerName} · ${tickets.length} כרטיסים · ${t.eventTitle}`, { subjectUid: t.ownerUid, eventId: t.eventId });
}

/** N12: deletes a stall tab and its inbox items. */
export async function deleteTab(actor: Actor, t: Tab, open: AppNotification[]) {
  await write.batch([{ op: 'remove', col: 'tabs', id: t.id }, ...open.filter((n) => n.refId === t.id).map((n) => ({ op: 'remove' as const, col: 'notifications', id: n.id }))]);
  logActivity(actor, 'tab', t.id, 'deleted', `${t.guestName} · ${t.total} ₪ · ${t.eventTitle}`, { subjectUid: t.guestUid, eventId: t.eventId });
}

// ---------- guests (M5) ----------
/** Approves orders as paid (the guest said they transferred). Returns the tickets as they were, for undo. */
export async function approveOrders(actor: Actor, orders: Ticket[][], open: AppNotification[]): Promise<Ticket[][]> {
  const before = orders.map((o) => o.map((t) => ({ ...t })));
  for (const o of orders) {
    const owing = o.filter((t) => t.paymentStatus === 'pending' || t.paymentStatus === 'claimed');
    if (!owing.length) continue;
    await setOrderPayment(actor, owing, 'paid');
    await handleNotificationsFor(open, o[0].orderId, actor);
  }
  return before;
}
/** A manager adds a registration by hand (phone call, walk-in). The rules let a person create only their own tickets,
 *  so the manager is the owner; the guest's name and phone are on the tickets. */
export async function addGuestOrder(actor: Actor, e: FarmEvent, g: { name: string; phone: string; count: number; paid: boolean }) {
  if (!g.name.trim() || !contactPhoneOk(g.phone)) throw new Error('יש למלא שם מלא ומספר טלפון תקין');
  if (e.published === false || !e.open || !(eventMillis(e.end) > nowMs()) || ('closed' in e && e.closed)) throw new Error('ההרשמה לאירוע הסתיימה או סגורה');
  if (!Number.isInteger(g.count) || g.count < 1 || g.count > (e.maxPerOrder || 20)) throw new Error('כמות הכרטיסים חורגת מהמותר להזמנה');
  const orderId = newId('tickets');
  const now = nowIso();
  const status: PaymentStatus = e.price > 0 ? 'pending' : 'free';
  const ids: string[] = [];
  const ops = Array.from({ length: g.count }, (_, i) => {
    const id = newId('tickets'); ids.push(id);
    const t: Omit<Ticket, 'id'> = {
      eventId: e.id, eventTitle: e.title, orderId, index: i + 1, total: g.count, ownerUid: actor.uid, selfRegistered: false, ownerName: g.name.trim(), ownerPhone: g.phone.trim(),
      holderName: '', secret: randomSecret(), price: e.price, paymentStatus: status, status: 'valid', scans: [], entries: 0, answers: {}, createdAt: now, updatedAt: now,
    };
    return { op: 'set' as const, col: 'tickets', id, data: t as unknown as Record<string, unknown> };
  });
  await write.batch(ops);
  logActivity(actor, 'ticket', orderId, 'ordered', `${g.name.trim()} · ${g.count} כרטיסים · ${e.title} · נוסף/ה על ידי ${actor.name}`, { eventId: e.id });
  if (g.paid && e.price > 0) {
    await write.batch(ids.map((id) => ({ op: 'update' as const, col: 'tickets', id, data: { paymentStatus: 'paid', paidAt: serverNow(), updatedAt: now } })));
    logActivity(actor, 'ticket', orderId, 'paid', `${g.name.trim()} · ${e.title} · ${e.price * g.count} ₪ · ${g.count} כרטיסים`, { eventId: e.id });
  }
  return orderId;
}

// ---------- reminders (V5, M5, N12) ----------
/** Stamps reminderSentAt on the documents behind a reminder (tickets of an order, or a tab). */
export async function stampReminder(actor: Actor, eventId: string, kind: 'tickets' | 'tab', ids: string[]) {
  const at = nowIso();
  if (!ids.length) return;
  await write.batch([
    ...ids.map((id) => ({ op: 'update' as const, col: kind === 'tab' ? 'tabs' : 'tickets', id, data: { reminderSentAt: at } })),
    activityOp(actor, kind === 'tab' ? 'tab' : 'ticket', ids[0], 'saved', 'תזכורת תשלום', { eventId }),
  ]);
}
/** Trust-based approval of debts: tickets become paid, tabs paid; open notifications about them are closed. */
export async function approveDebts(actor: Actor, debts: EventDebt[], tickets: Ticket[], tabs: Tab[], open: AppNotification[]) {
  for (const d of debts) {
    if (d.kind === 'tickets') {
      const list = tickets.filter((t) => d.ids.includes(t.id));
      if (list.length) await setOrderPayment(actor, list, 'paid');
    } else {
      const t = tabs.find((x) => x.id === d.refId);
      if (t) await setTabStatus(actor, t, 'paid');
    }
    await handleNotificationsFor(open, d.refId, actor);
  }
}

// ---------- products (N9, N10) ----------
export async function saveProductV2(eventId: string, data: { name: string; price: number; active: boolean; sort: number; unit?: string }, existing?: ProductV2) {
  const id = existing?.id || newId('products');
  const doc: Record<string, unknown> = { name: data.name.trim(), price: data.price, active: data.active, sort: data.sort };
  if (existing && 'catalogId' in existing) { doc.catalogId = existing.catalogId; if ('catalogProductId' in existing) doc.catalogProductId = existing.catalogProductId; }
  if (data.unit?.trim()) doc.unit = data.unit.trim();
  await write.set(`events/${eventId}/products`, id, doc);
  return id;
}
export const setProductActive = (actor: Actor, eventId: string, p: ProductV2, active: boolean) => write.batch([
  { op: 'update', col: `events/${eventId}/products`, id: p.id, data: { active } },
  activityOp(actor, 'event', p.id, 'edited', 'זמינות מוצר בדוכן', { eventId }),
]);
/** N9 ↑/↓: the new order written as sort 1..n (only the products whose place changed). */
export async function reorderProducts(actor: Actor, eventId: string, ordered: ProductV2[]) {
  const ops = ordered.map((p, i) => ({ p, sort: i + 1 })).filter(({ p, sort }) => p.sort !== sort)
    .map(({ p, sort }) => ({ op: 'update' as const, col: `events/${eventId}/products`, id: p.id, data: { sort } }));
  if (ops.length) await write.batch([...ops, activityOp(actor, 'event', eventId, 'edited', 'סדר מוצרים בדוכן', { eventId })]);
}

// ---------- files (V3) ----------
export async function addFileV2(eventId: string, f: Omit<EventFileV2, 'id'>) {
  const id = newId('files');
  const doc: Record<string, unknown> = { name: f.name, url: f.url, kind: f.kind, by: f.by, at: f.at };
  if (f.mime) doc.mime = f.mime;
  if (f.size) doc.size = f.size;
  await write.set(`events/${eventId}/files`, id, doc);
  return id;
}
export const removeFileV2 = (eventId: string, id: string) => write.remove(`events/${eventId}/files`, id);
/** Links saved by the old app live in the event document (`files`, up to 30): removing one rewrites that list. */
export const removeLegacyFile = (e: FarmEvent, index: number) =>
  write.update('events', e.id, { files: (e.files || []).filter((_, i) => i !== index), updatedAt: nowIso() });

// ---------- staffing (V4) ----------
type Person = Staffing['people'][number];
/** Read-modify-write of one station: two managers assigning at once never overwrite each other. */
async function changeStation(eventId: string, station: { id: string; station: string; needed?: number }, fn: (people: Person[]) => Person[]) {
  const col = `events/${eventId}/staffing`;
  await transact(async (tx) => {
    const registry = await tx.get<StationRegistry>(stationCollection, stationRegistryId) || emptyRegistry;
    if (!stationWritable(registry, station.id)) throw new ConflictError('התחנה עוברת או הוסרה. בחרו תחנה אחרת.');
    const cur = await tx.get<Staffing>(col, station.id);
    const people = fn(cur?.people ? [...cur.people] : []);
    tx.set(col, station.id, { station: registry.stations[station.id]?.name || cur?.station || station.station, people, needed: cur?.needed ?? station.needed ?? 1, ...(cur?.location ? { location: cur.location } : {}) });
  }, { serverOnly: true });
}
/** Sets where one station is at one event (a farm place or free text), or clears it. Other events and the people list are untouched. */
export async function saveStationLocation(actor: Actor, e: FarmEvent, station: { id: string; station: string; needed?: number }, location: StationLocation | null) {
  const clean = cleanStationLocation(location);
  if (location && !clean) throw new ConflictError('בחרו מקום מהמפה או כתבו מיקום.');
  const col = `events/${e.id}/staffing`;
  await transact(async (tx) => {
    const registry = await tx.get<StationRegistry>(stationCollection, stationRegistryId) || emptyRegistry;
    if (!stationWritable(registry, station.id)) throw new ConflictError('התחנה עוברת או הוסרה. בחרו תחנה אחרת.');
    const cur = await tx.get<Staffing>(col, station.id);
    tx.set(col, station.id, { station: registry.stations[station.id]?.name || cur?.station || station.station, people: cur?.people ? [...cur.people] : [], needed: cur?.needed ?? station.needed ?? 1, ...(clean ? { location: clean } : {}) });
  }, { serverOnly: true });
  logActivity(actor, 'event', e.id, 'edited', `${e.title}: מיקום ${station.station} ${clean ? 'עודכן ל' + stationLocationLabel(clean) : 'הוסר'}`, { eventId: e.id });
}
/** Free-text locations managers typed at any event, newest event first, so a later event can pick one again. Managers only (reads every event). */
export function usePreviousStationTexts(enabled: boolean, version: string) {
  const [texts, setTexts] = useState<string[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    (async () => {
      const events = (await readOnce<FarmEvent>('events', {})).sort((a, b) => eventMillis(b.start) - eventMillis(a.start));
      const seen = new Set<string>(), out: string[] = [];
      for (let i = 0; i < events.length && out.length < 12; i += 15) {
        const lists = await Promise.all(events.slice(i, i + 15).map((x) => readOnce<Staffing>(`events/${x.id}/staffing`, {})));
        for (const rows of lists) for (const r of rows) { const t = r.location?.text; if (t && !seen.has(t)) { seen.add(t); out.push(t); } }
      }
      if (live) setTexts(out.slice(0, 12));
    })().catch(() => {});
    return () => { live = false; };
  }, [enabled, version]);
  return texts;
}
export async function assignToStation(actor: Actor, e: FarmEvent, station: { id: string; station: string; needed?: number }, person: Person) {
  await changeStation(e.id, station, (people) => {
    if (people.some((p) => p.uid === person.uid)) throw new ConflictError('לא נשמר. כבר משובץ בעמדה הזאת.');
    return [...people, person];
  });
  logActivity(actor, 'event', e.id, 'edited', `${e.title}: ${person.name} שובץ/ה ל${station.station}${person.hours ? ' · ' + hoursText(person.hours) : ''}`, { eventId: e.id, subjectUid: person.uid });
  await notify([person.uid], {
    kind: 'event', title: `${e.title}: ${station.station}`, sub: `${dayName(e.start)} ${ddmm(e.start)}${person.hours ? ' · ' + hoursText(person.hours) : ''}`,
    link: `/farm/events/${e.id}`, refId: e.id, by: actor,
  }).catch(() => {});
}
export async function updateStationPerson(actor: Actor, e: FarmEvent, station: { id: string; station: string }, uid: string, hours: string, assignmentId?:string) {
  await changeStation(e.id, station, (people) => {
    const matches=people.filter((p)=>p.uid===uid && (!assignmentId || assignmentKey(p)===assignmentId));
    if (matches.length!==1) throw new ConflictError('בחרו שיבוץ אחד מהרשימה המעודכנת.');
    return people.map((p)=>p===matches[0] ? {...p,hours} : p);
  });
  logActivity(actor, 'event', e.id, 'edited', `${e.title}: שעות ב${station.station} עודכנו`, { eventId: e.id, subjectUid: uid });
}
export async function removeFromStation(actor: Actor, e: FarmEvent, station: { id: string; station: string }, person: Person) {
  await changeStation(e.id, station, (people) => people.filter((p) => assignmentKey(p) !== assignmentKey(person)));
  logActivity(actor, 'event', e.id, 'edited', `${e.title}: ${person.name} הוסר/ה מ${station.station}`, { eventId: e.id, subjectUid: person.uid });
}

// ---------- tabs (N12) ----------
export const tabClaimedAt = (t: Tab) => (t as Tab & { claimedAt?: string }).claimedAt || t.updatedAt;
export async function approveTab(actor: Actor, t: Tab, open: AppNotification[]) {
  await setTabStatus(actor, t, 'paid');
  await handleNotificationsFor(open, t.id, actor);
}

export type EventAssignment = Staffing['people'][number] & { role?: string; startsAt?: string; endsAt?: string };
/** Editing an assignment can change its station. Move both rows in the same transaction. */
export async function saveEventAssignment(actor: Actor, event: FarmEvent, station: Staffing, person: EventAssignment, previous?: Staffing) {
  if (!previous) return assignToStation(actor, event, station, person);
  const col = 'events/' + event.id + '/staffing';
  await transact(async (tx) => {
    const registry = await tx.get<StationRegistry>(stationCollection, stationRegistryId) || emptyRegistry;
    if (!stationWritable(registry, previous.id) || !stationWritable(registry, station.id)) throw new ConflictError('רשימת התחנות השתנתה. פתחו את השיבוץ מחדש.');
    const from = await tx.get<Staffing>(col, previous.id);
    if (!from?.people.some((p) => assignmentKey(p) === assignmentKey(person))) throw new ConflictError('השיבוץ השתנה. פתחו אותו מחדש.');
    if (station.id === previous.id) {
      tx.update(col, previous.id, { people: from.people.map((p) => assignmentKey(p) === assignmentKey(person) ? {...p, ...person} : p) });
      return;
    }
    const target = await tx.get<Staffing>(col, station.id);
    if (target?.people.some((p) => assignmentKey(p) === assignmentKey(person))) throw new ConflictError('האדם כבר משובץ בתחנה שבחרתם.');
    tx.update(col, previous.id, {people:from.people.filter((p) => assignmentKey(p) !== assignmentKey(person))});
    tx.set(col, station.id, {station:registry.stations[station.id]?.name || target?.station || station.station, needed:target?.needed ?? station.needed, people:[...(target?.people || []),person]});
  }, { serverOnly: true });
  logActivity(actor, 'event', event.id, 'edited', 'עודכן שיבוץ של ' + person.name + ' בתחנת ' + station.station, {eventId:event.id,subjectUid:person.uid});
}
