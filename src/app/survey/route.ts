// Routing over confirmed, recorded trails only. No off-trail guessing: a route exists only when the
// recorded trails and their confirmed connections join the two places for the chosen mode.
import type { Place } from '../types';
import { connectionCurrent, sections, type Mode, type Point, type Trail, type Vertex } from './model';

export type RouteMode = Extract<Mode, 'walk' | 'vehicle'>;
export type RouteResult =
  | { ok: true; points: Point[]; meters: number; trails: string[]; startGap?: number; access?: Point[] }
  | {
      ok: false;
      reason: 'same' | 'origin' | 'destination' | 'disconnected' | 'weak' | 'offtrail' | 'stale' | 'vehicle';
      nearest?: number;
    };
export type Here = { lat: number; lng: number; accuracy?: number | null; at?: number };
export const STALE_MS = 15000;
// "My location" is never part of the confirmed graph. A fresh, precise fix near a confirmed trail point
// only picks where the confirmed route STARTS; the short gap to it is reported separately as unverified
// (not counted in the route distance, no driving across it). Beyond SNAP_METERS there is no route.
export const HERE = 'here';
export const SNAP_METERS = 30;
type Drawn = { trail: Trail; points: Vertex[] };

export function distance(a: Point, b: Point) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function findRoute(
  places: Place[],
  trails: Drawn[],
  fromId: string,
  toId: string,
  mode: RouteMode,
  here?: Here | null,
  now = Date.now()
): RouteResult {
  if (fromId === toId) return { ok: false, reason: 'same' };
  const docs = trails.map((t) => t.trail);
  const usable = trails.filter(
    ({ trail, points }) =>
      trail.status === 'confirmed' && trail.modes.includes(mode) && !trail.unsuitableModes?.includes(mode) && points.length
  );
  const at = new Map<string, Point>();
  const edges = new Map<string, { to: string; cost: number }[]>();
  const link = (a: string, b: string) => {
    const pa = at.get(a),
      pb = at.get(b);
    if (!pa || !pb) return;
    const cost = distance(pa, pb);
    edges.set(a, [...(edges.get(a) ?? []), { to: b, cost }]);
    edges.set(b, [...(edges.get(b) ?? []), { to: a, cost }]);
  };
  const vertexKey = (trail: string, seq: number) => 't:' + trail + ':' + seq;
  for (const { trail, points } of usable)
    for (const v of points) at.set(vertexKey(trail.id, v.seq), v);
  for (const p of places) if (!p.archived) at.set('p:' + p.id, p);
  for (const { trail, points } of usable) {
    for (const group of sections(points))
      for (let i = 1; i < group.length; i++) link(vertexKey(trail.id, group[i - 1].seq), vertexKey(trail.id, group[i].seq));
    for (const c of trail.connections ?? []) {
      if (c.mode !== mode || !connectionCurrent(c, places, docs)) continue;
      if (c.target === 'place') link(vertexKey(trail.id, c.at), 'p:' + c.targetId);
      else if (usable.some((u) => u.trail.id === c.targetId)) link(vertexKey(trail.id, c.at), vertexKey(c.targetId, c.targetVertex));
    }
  }
  let startGap: number | undefined;
  let start = '';
  if (fromId === HERE) {
    if (!here) return { ok: false, reason: 'origin' };
    if (mode === 'vehicle') return { ok: false, reason: 'vehicle' };
    if (!Number.isFinite(here.at) || now - here.at! > STALE_MS || here.at! > now + 2000) return { ok: false, reason: 'stale' };
    if (here.accuracy == null || !(here.accuracy >= 0) || here.accuracy > SNAP_METERS) return { ok: false, reason: 'weak' };
    let near = '',
      low = Infinity;
    for (const [k, v] of at) {
      if (!edges.get(k)?.length) continue;
      const d = distance(here, v);
      if (d < low) (low = d), (near = k);
    }
    if (!near || low > SNAP_METERS) return { ok: false, reason: 'offtrail', nearest: near ? low : undefined };
    startGap = low;
    start = near;
  }
  const from = fromId === HERE ? start : 'p:' + fromId,
    to = 'p:' + toId;
  if (!edges.get(from)?.length) return { ok: false, reason: 'origin' };
  if (!edges.get(to)?.length) return { ok: false, reason: 'destination' };
  const best = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, string>();
  const todo = new Set<string>([from]);
  while (todo.size) {
    let node = '',
      low = Infinity;
    for (const n of todo) {
      const d = best.get(n)!;
      if (d < low) (low = d), (node = n);
    }
    todo.delete(node);
    if (node === to) break;
    for (const e of edges.get(node) ?? []) {
      const d = low + e.cost;
      if (d < (best.get(e.to) ?? Infinity)) {
        best.set(e.to, d);
        prev.set(e.to, node);
        todo.add(e.to);
      }
    }
  }
  if (!best.has(to)) return { ok: false, reason: 'disconnected' };
  const chain = [to];
  while (chain[0] !== from) chain.unshift(prev.get(chain[0])!);
  const names = new Set<string>();
  for (const n of chain) {
    const id = n.startsWith('t:') ? n.split(':')[1] : '';
    const t = docs.find((x) => x.id === id);
    if (t) names.add(t.name);
  }
  return { ok: true, points: chain.map((n) => at.get(n)!).map(({ lat, lng }) => ({ lat, lng })), meters: best.get(to)!, trails: [...names], startGap, access: startGap != null && here ? [{ lat: here.lat, lng: here.lng }, { lat: at.get(start)!.lat, lng: at.get(start)!.lng }] : undefined };
}

export function reachable(places: Place[], trails: Drawn[], mode: RouteMode) {
  // Places that at least one confirmed trail connection reaches for this mode.
  const docs = trails.map((t) => t.trail);
  const ids = new Set<string>();
  for (const { trail } of trails)
    if (trail.status === 'confirmed' && trail.modes.includes(mode) && !trail.unsuitableModes?.includes(mode))
      for (const c of trail.connections ?? [])
        if (c.mode === mode && c.target === 'place' && connectionCurrent(c, places, docs)) ids.add(c.targetId);
  return ids;
}
