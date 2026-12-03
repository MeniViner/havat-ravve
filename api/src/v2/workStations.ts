import { catalogStations, cleanStationName, emptyRegistry, moveStationPeople, stationCollection, stationRegistryId,
  type StationRegistry, type StationPerson } from '../../../shared/work-stations';
import { forbidden, isManager, nowIso } from '../core';
import { ApiError, invalid } from '../http';
import { autoId } from '../util';
import { def, eventIso, opt, req, str, type Ctx } from '../writes';
import type { Write } from '../firestore';

const moving = () => new ApiError('STALE_WRITE', 'another station transfer is in progress');
async function registry(c: Ctx) {
  if (!isManager(c.caller)) throw forbidden('only managers may change work stations');
  const current = await c.fs.get(stationCollection, stationRegistryId, c.tx);
  return (current?.data as StationRegistry | undefined) || emptyRegistry;
}
async function catalog(c: Ctx, reg: StationRegistry) {
  const rows = await c.fs.query({ from: [{ collectionId: 'staffing', allDescendants: true }], select: { fields: [{ fieldPath: 'station' }] } }, '', c.tx);
  return catalogStations(reg, rows.filter(r => r.name.startsWith(c.fs.name('events', '')) && typeof r.data.station === 'string')
    .map(r => ({ id: r.id, name: String(r.data.station) })));
}
def('workStations.save', 'events:write', 'יצירה ושינוי שם של תחנת עבודה בחווה', {
  name: str(60, 'שם תחנה', true, 1), stationId: opt(), previousName: str(60, 'השם הקודם, לעריכה'),
}, async (c) => {
  const reg = await registry(c);
  if (reg.moving) throw moving();
  const names = await catalog(c, reg);
  const id = c.input.stationId || autoId(), name = cleanStationName(c.input.name);
  const old = names.find(s => s.id === id);
  if (c.input.stationId && (!old || old.name !== c.input.previousName)) throw new ApiError('STALE_WRITE', 'station was renamed or removed');
  if (names.some(s => s.id !== id && cleanStationName(s.name).toLocaleLowerCase('he') === name.toLocaleLowerCase('he')))
    throw invalid('name', 'station name already in use');
  const stations = { ...reg.stations };
  for (const row of names) stations[row.id] ||= { name: row.name, archived: false };
  stations[id] = { name, archived: false };
  return { writes: [c.fs.set(stationCollection, stationRegistryId, { stations, moving: null })], refs: [], data: { stationId: id, name } };
});

function stillStaffing(event: Record<string, unknown>) {
  if (event.closed) return false;
  try { return Date.parse(eventIso(event.end || event.start)) > Date.now(); }
  catch { return false; } // Historical records occasionally lack a usable date.
}

// The web app uses the same transfer lock. A server-private cursor makes short transactions resumable on larger farms.
const moveCol = 'api_station_moves';
const pageSize = 12;
def('workStations.retire', 'events:write', 'הסרת תחנת עבודה והעברת השיבוצים באירועים פעילים', {
  stationId: req(), replacementId: opt(),
}, async (c) => {
  const from = c.input.stationId, to = c.input.replacementId || '';
  if (to === from) throw invalid('replacementId', 'choose a different station');
  const reg = await registry(c);
  if (reg.stations[from]?.archived) return { writes: [], refs: [], data: { done: true } };
  if (reg.moving && (reg.moving.from !== from || reg.moving.to !== to)) throw moving();
  const cursor = await c.fs.get(moveCol, stationRegistryId, c.tx);
  const stations = { ...reg.stations };
  if (!reg.moving) {
    const names = await catalog(c, reg);
    for (const id of [from, to].filter(Boolean)) {
      const row = names.find(s => s.id === id);
      if (!row) throw invalid('stationId', 'unknown or archived station');
      stations[id] ||= { name: row.name, archived: false };
    }
  }
  const lock = reg.moving || { from, to, startedAt: nowIso() };
  const same = reg.moving && cursor?.data.startedAt === lock.startedAt && cursor.data.from === from && cursor.data.to === to;
  const after = same ? String(cursor?.data.after || '') : '';
  const checking = !to && (!same || cursor?.data.checking === true);
  const page = await c.fs.query({ from: [{ collectionId: 'events' }], orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    select: { fields: ['start', 'end', 'closed'].map(fieldPath => ({ fieldPath })) }, limit: pageSize + 1,
    ...(after ? { startAt: { values: [{ referenceValue: c.fs.name('events', after) }], before: false } } : {}) }, '', c.tx);
  const writes: Write[] = [];
  for (const event of page.slice(0, pageSize)) {
    if (!stillStaffing(event.data)) continue;
    const col = 'events/' + event.id + '/staffing', source = await c.fs.get(col, from, c.tx);
    if (!source) continue;
    const people = (source.data.people || []) as StationPerson[];
    if (!to && people.length) {
      return { writes: [c.fs.set(stationCollection, stationRegistryId, { stations, moving: null }), c.fs.remove(moveCol, stationRegistryId)],
        refs: [], data: { done: false, replacementRequired: true } };
    }
    if (checking) continue;
    if (to && people.length) {
      const target = await c.fs.get(col, to, c.tx);
      const combined = moveStationPeople(from, people, (target?.data.people || []) as StationPerson[]);
      writes.push(c.fs.set(col, to, { ...target?.data, station: stations[to].name, needed: target?.data.needed ?? source.data.needed ?? 1, people: combined }));
    }
    writes.push(c.fs.remove(col, from, source.updateTime));
  }
  const more = page.length > pageSize, done = !more && !checking;
  if (done) {
    stations[from] = { ...stations[from], archived: true, ...(to ? { replacementId: to } : {}) };
    writes.push(c.fs.remove(moveCol, stationRegistryId));
  } else {
    writes.push(c.fs.set(moveCol, stationRegistryId, { ...lock, after: more ? page[pageSize - 1].id : '', checking: checking && more }));
  }
  writes.push(c.fs.set(stationCollection, stationRegistryId, { stations, moving: done ? null : lock }));
  return { writes, refs: [], data: { done, replacementRequired: false } };
}, ['While done is false, call again with the same station pair and a fresh Idempotency-Key. If replacementRequired is true, choose a destination. Closed events retain their history.']);
