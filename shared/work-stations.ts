// The keys are station identities. Names may change while closed event rows keep their snapshots.
export const stationCollection = 'work_stations';
export const stationRegistryId = 'farm';
export const defaultStations = { gate: 'שער', stall: 'דוכן', parking: 'חניה' } as const;
export type WorkStation = { id: string; name: string };
export type StationRecord = { name: string; archived: boolean; replacementId?: string };
export type StationMove = { from: string; to: string; startedAt: string };
export type StationRegistry = { id: string; stations: Record<string, StationRecord>; moving: StationMove | null };
export type StationPerson = { uid: string; name: string; hours: string; role?: string; startsAt?: string; endsAt?: string; assignmentId?: string };
export const emptyRegistry: StationRegistry = { id: stationRegistryId, stations: {}, moving: null };
export const cleanStationName = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ');
export const assignmentKey = (person: StationPerson) => person.assignmentId || person.uid;

export function catalogStations(registry: StationRegistry, legacy: WorkStation[] = []): WorkStation[] {
  const names = new Map(Object.entries(defaultStations) as [string, string][]);
  for (const row of legacy) if (!names.has(row.id)) names.set(row.id, row.name);
  for (const [id, record] of Object.entries(registry.stations)) {
    if (record.archived) names.delete(id);
    else names.set(id, record.name);
  }
  return [...names].map(([id, name]) => ({ id, name }));
}
export function stationWritable(registry: StationRegistry, id: string) {
  return !registry.stations[id]?.archived && registry.moving?.from !== id;
}
/** The same person can be assigned at two stations with different jobs or hours. Retain each shift. */
export function moveStationPeople(sourceId: string, source: StationPerson[], target: StationPerson[]): StationPerson[] {
  const used = new Set(target.map(assignmentKey));
  return [...target, ...source.map((person, index) => {
    let id = person.assignmentId || 'shift:' + encodeURIComponent(sourceId) + ':' + encodeURIComponent(person.uid);
    if (used.has(id)) {
      const base = id + ':' + index;
      id = base;
      let suffix = 1;
      while (used.has(id)) id = base + ':' + suffix++;
    }
    used.add(id);
    return { ...person, assignmentId: id };
  })];
}

/** Where a station is for one event: a place on the farm map, or free text. Never both. Stored on that event's staffing row. */
export type StationLocation = { placeId?: string; placeName?: string; lat?: number; lng?: number; text?: string };
export const stationLocationTextMax = 120;
export function cleanStationLocation(value: StationLocation | null | undefined): StationLocation | null {
  if (!value) return null;
  const text = (value.text || '').normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (text) return { text: text.slice(0, stationLocationTextMax) };
  if (value.placeId && value.placeName && Number.isFinite(value.lat) && Number.isFinite(value.lng))
    return { placeId: value.placeId, placeName: value.placeName.slice(0, 80), lat: value.lat, lng: value.lng };
  return null;
}
export const stationLocationLabel = (value: StationLocation | null | undefined) => value?.text || value?.placeName || '';

/** Every distinct free-text station location across all events, newest event first. No cap: older ones stay selectable. */
export async function collectStationTexts(
  readEvents: () => Promise<{ id: string; start?: unknown }[]>,
  readStaffing: (eventId: string) => Promise<{ location?: StationLocation | null }[]>,
  millis: (start: unknown) => number,
): Promise<string[]> {
  const events = (await readEvents()).slice().sort((a, b) => millis(b.start) - millis(a.start));
  const seen = new Set<string>(), out: string[] = [];
  for (let i = 0; i < events.length; i += 15) {
    const lists = await Promise.all(events.slice(i, i + 15).map((x) => readStaffing(x.id)));
    for (const rows of lists) for (const r of rows) { const t = r.location?.text; if (t && !seen.has(t)) { seen.add(t); out.push(t); } }
  }
  return out;
}
