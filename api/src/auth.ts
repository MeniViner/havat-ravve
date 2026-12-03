// Who is calling and what they may do. Permissions come only from the server-side registry below:
// credential -> allowed actors -> role -> scopes. Nothing the client sends (a "role" field, a header)
// can raise them.
import { ApiError } from './http';
import { sameHex, sha256hex } from './util';

export type Scope =
  | 'tasks:read' | 'tasks:create' | 'tasks:assign' | 'tasks:complete' | 'tasks:edit' | 'tasks:delete' | 'templates:read' | 'templates:write'
  | 'projects:read' | 'projects:write' | 'projects:take'
  | 'people:read' | 'people:write' | 'people:block' | 'people:delete' | 'shopping:read' | 'shopping:write' | 'shopping:delete' | 'places:read' | 'places:write'
  | 'events:read' | 'events:write' | 'events:delete' | 'tickets:read' | 'tickets:write' | 'tabs:read' | 'tabs:write' | 'tabs:settle'
  | 'vendors:read' | 'vendors:write' | 'vendors:take' | 'visits:read' | 'visits:write' | 'donations:read' | 'donations:write' | 'donations:delete'
  | 'notifications:read' | 'notifications:write' | 'calendar:read' | 'calendar:write' | 'activity:read'
  | 'settings:read' | 'settings:write' | 'overview:read' | 'system:read'
  | 'presence:write' | 'presence:remove' | 'presence:write:any' | 'broadcasts:read' | 'broadcasts:write' | 'broadcasts:urgent' | 'me:read' | 'me:write' | 'notify:team' | 'notify:all';
export type ActorRole = 'owner' | 'manager' | 'staff';

export type ActorDef = {
  id: string;
  role: ActorRole;
  /** The person this actor writes as, in the same {uid, name} shape the app stores. */
  person: { uid: string; name: string };
};

export type Caller = { credentialId: string; actor: ActorDef; scopes: ReadonlySet<Scope>; keyVersion?: 'current' | 'previous'; /** The key's name from the console (keys.ts). */ label?: string; /** The key carries only some of its person's permissions (keys.ts scopes). */ limited?: boolean; /** Preserves vendor broadcasts for keys created before audience scopes. */ legacyExternalBroadcasts?: boolean };

/** Mirrors firestore.rules: staff = isStaff(), manager/owner = isManager(). Owner-only cases are checked in the operation. */
const STAFF: Scope[] = [
  'tasks:read', 'tasks:create', 'tasks:complete', 'tasks:edit', 'tasks:delete', 'templates:read', 'shopping:read', 'shopping:write', 'shopping:delete', 'places:read',
  'events:read', 'tickets:read', 'tabs:read', 'tabs:write', 'vendors:read', 'vendors:take', 'activity:read', 'settings:read', 'overview:read',
  // the farm calendar and their own presence (firestore.rules calendar: read isStaff, presence own), broadcasts sent to them, their own notifications
  'calendar:read', 'presence:write', 'presence:remove', 'broadcasts:read', 'me:read', 'me:write',
  // projects opened to volunteers (audience 'team'): take, release, finish and post updates on steps (firestore.rules projects/steps)
  'projects:read', 'projects:take',
];
const MANAGER: Scope[] = [
  ...STAFF, 'tasks:assign', 'templates:write', 'projects:write', 'people:read', 'people:write', 'people:block', 'people:delete', 'events:write', 'events:delete', 'tickets:write', 'tabs:settle',
  'vendors:write', 'visits:read', 'visits:write', 'donations:read', 'donations:write', 'donations:delete', 'notifications:read', 'notifications:write',
  'calendar:write', 'settings:write', 'system:read', 'presence:write:any', 'broadcasts:write', 'broadcasts:urgent', 'notify:team', 'notify:all',
];
export const ROLE_SCOPES: Record<ActorRole, Scope[]> = { owner: [...MANAGER, 'places:write'], manager: MANAGER, staff: STAFF };
/** Every scope there is (the console offers a key a part of them). */
export const ALL_SCOPES: readonly Scope[] = [...new Set(ROLE_SCOPES.owner)];

/**
 * Synthetic actors, for tests. Real people are actors named "user:<uid>": a credential lists them, and
 * their name and role come from that person's profile in the app (users/<uid>) on every request, so a
 * role change or a block in the app takes effect here too (within the cache below).
 */
export const ACTORS: Record<string, ActorDef> = {
  'actor-demo-owner': { id: 'actor-demo-owner', role: 'owner', person: { uid: 'synthetic-owner', name: 'בעלים (סינתטי)' } },
  'actor-demo-staff': { id: 'actor-demo-staff', role: 'staff', person: { uid: 'synthetic-staff', name: 'מתנדב (סינתטי)' } },
};

export const seesManagerTasks = (a: ActorDef) => a.role === 'owner' || a.role === 'manager';

/**
 * API_CREDENTIALS (a secret) is a JSON array of { id, sha256, actors }. Only the SHA-256 of each key is
 * stored; `actors[0]` is the default actor for that key.
 */
/**
 * One key per person (or per assistant). Revoking sets "disabled"; rotating replaces "sha256" (same id,
 * same actors); "expiresAt" (ISO time) ends a key on its own. Managed with api/scripts/keys.mjs.
 */
export type CredentialDef = {
  id: string; sha256: string; actors: string[]; disabled?: boolean; expiresAt?: string;
  /** Keys managed in the owners' console (keys.ts, TOKEN_KV): the name shown in the assistant log, and who made it when. */
  label?: string; createdAt?: string; createdBy?: string; updatedAt?: string;
  /** A limited key (the console): only these scopes, and never more than its person's role allows. Absent: the role's. */
  scopes?: string[];
  scopeVersion?: 2;
  /** During a rotation the replaced key keeps working until previousUntil, so the client can switch over. */
  previousSha256?: string; previousUntil?: string;
};

/** Keep old explicit grants when a permission is split. New lists use only the scopes they name. */
const LEGACY_SCOPES: Record<string, readonly Scope[]> = {
  'tasks:edit': ['tasks:delete'],
  'people:write': ['people:block', 'people:delete'],
  'events:write': ['events:delete'],
  'donations:write': ['donations:delete'],
  'presence:write': ['presence:write:any', 'presence:remove'],
  'shopping:write': ['shopping:delete'],
  'broadcasts:write': ['broadcasts:urgent'],
  'notify:write': ['notify:team', 'notify:all'],
};
export function credentialScopes(key: CredentialDef): string[] | null {
  if (!Array.isArray(key.scopes)) return null;
  if (key.scopeVersion === 2) return key.scopes;
  const grants = new Set(key.scopes);
  for (const scope of key.scopes) {
    if (Object.hasOwn(LEGACY_SCOPES, scope)) for (const added of LEGACY_SCOPES[scope]) grants.add(added);
  }
  grants.delete('notify:write');
  return [...grants].sort();
}

const earliest = (a?: string, b?: string) => (!a ? b : !b ? a : a < b ? a : b);
/** The keys in the API_CREDENTIALS secret (the original registry; the console's keys in KV override them by id). */
export function credentials(raw: string | undefined, stored: CredentialDef[] = []): CredentialDef[] {
  if (!raw && !stored.length) throw new ApiError('INTERNAL', 'API_CREDENTIALS is not configured');
  if (!raw) return stored;
  let list: unknown;
  try { list = JSON.parse(raw); } catch { throw new ApiError('INTERNAL', 'API_CREDENTIALS is not valid JSON'); }
  if (!Array.isArray(list)) throw new ApiError('INTERNAL', 'API_CREDENTIALS must be an array');
  const valid = (c: unknown): c is CredentialDef => {
    const x = c as CredentialDef;
    return !!x && typeof x.id === 'string' && typeof x.sha256 === 'string' && /^[0-9a-f]{64}$/.test(x.sha256) && Array.isArray(x.actors) && x.actors.length > 0;
  };
  const byId = new Map<string, CredentialDef>();
  for (const c of list.filter(valid)) byId.set(c.id, c);
  for (const c of stored.filter(valid)) {
    // a key from the secret that the console once edited: revoking or expiring it in the secret still counts
    const s = byId.get(c.id);
    byId.set(c.id, s ? { ...c, disabled: c.disabled || s.disabled, expiresAt: earliest(c.expiresAt, s.expiresAt) } : c);
  }
  return [...byId.values()];
}

/** Loads users/<uid>, or null when it does not exist. Supplied by the caller so this module has no I/O. */
export type ProfileLoader = (uid: string) => Promise<Record<string, unknown> | null>;

export const TEAM_ROLES: ReadonlySet<string> = new Set<ActorRole>(['owner', 'manager', 'staff']);
const PROFILE_TTL_MS = 60_000;
const profileCache = new Map<string, { at: number; actor: ActorDef | null }>();

/** A real person as an actor: only an active team member, with the role their profile has right now. */
export async function userActor(actorId: string, load: ProfileLoader): Promise<ActorDef | null> {
  const uid = actorId.slice('user:'.length);
  const hit = profileCache.get(uid);
  if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit.actor;
  const p = await load(uid);
  const role = String(p?.role) as ActorRole;
  const actor = p && p.status === 'active' && TEAM_ROLES.has(role) && typeof p.displayName === 'string' && p.displayName
    ? { id: actorId, role, person: { uid, name: p.displayName.slice(0, 80) } }
    : null;
  profileCache.set(uid, { at: Date.now(), actor });
  return actor;
}

export async function authenticate(req: Request, rawCredentials: string | undefined, loadProfile: ProfileLoader, stored: CredentialDef[] = []): Promise<Caller> {
  const header = req.headers.get('authorization') || '';
  const m = /^Bearer\s+(\S{16,256})$/i.exec(header);
  if (!m) throw new ApiError('UNAUTHENTICATED', header ? 'malformed Authorization header' : 'missing Authorization header');
  const presented = await sha256hex(m[1]);
  // compare against every credential so timing does not reveal which one matched
  let found: CredentialDef | null = null;
  let keyVersion: 'current' | 'previous' = 'current';
  const now = Date.now();
  for (const c of credentials(rawCredentials, stored)) {
    const cur = sameHex(presented, c.sha256);
    const prev = !!c.previousSha256 && /^[0-9a-f]{64}$/.test(c.previousSha256) && sameHex(presented, c.previousSha256) && Date.parse(c.previousUntil || '') > now;
    if ((cur || prev) && !found) { found = c; keyVersion = cur ? 'current' : 'previous'; }
  }
  if (!found) throw new ApiError('UNAUTHENTICATED', 'unknown API key');
  if (found.disabled) throw new ApiError('UNAUTHENTICATED', 'this API key was revoked', { credential: found.id });
  if (found.expiresAt && !(Date.parse(found.expiresAt) > Date.now())) throw new ApiError('UNAUTHENTICATED', 'this API key has expired', { credential: found.id });

  const requested = req.headers.get('x-actor-id');
  const actorId = requested ?? found.actors[0];
  if (!found.actors.includes(actorId)) throw new ApiError('FORBIDDEN', `credential ${found.id} may not act as ${actorId}`, { actor: actorId });
  const actor = /^user:[A-Za-z0-9_-]{1,128}$/.test(actorId) ? await userActor(actorId, loadProfile) : ACTORS[actorId];
  if (!actor) throw new ApiError('FORBIDDEN', `actor ${actorId} is not registered or not an active team member`, { actor: actorId });
  // a limited key keeps only the scopes it was given that the person's role has (a role change can only take away)
  const role = ROLE_SCOPES[actor.role];
  const grants = credentialScopes(found);
  const scopes = grants ? role.filter((s) => grants.includes(s)) : role;
  const legacyExternalBroadcasts = found.scopeVersion !== 2 && !!found.scopes?.includes('broadcasts:write');
  return { credentialId: found.id, actor, scopes: new Set(scopes), keyVersion, ...(found.label ? { label: found.label } : {}), ...(grants ? { limited: true } : {}), ...(legacyExternalBroadcasts ? { legacyExternalBroadcasts } : {}) };
}

export function requireScope(c: Caller, scope: Scope) {
  if (!c.scopes.has(scope)) throw new ApiError('FORBIDDEN', `actor ${c.actor.id} has no scope ${scope}`, { requiredScope: scope });
}
