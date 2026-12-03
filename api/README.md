# Havat Ravve API

A Cloudflare Worker that lets Meni's personal assistant read and write farm tasks over HTTPS. It's a thin
gateway: a static catalog describes the operations, the Worker checks permissions, and Firestore is reached
through its REST API. A key acts as a **real person** (`user:<uid>`): name and role come from that
person's profile in the app on every request (cached 60 s), and only an active owner, manager or staff
member can act. Synthetic actors remain for tests. The production
project (`havat-ravve`) is served only when `PRODUCTION_APPROVED` names it too. Meni approved that on
2026-11-12, while the app is still being built.

Live: `https://havat-ravve-api.meniviner.workers.dev` (Workers Free).

```
assistant ──GET /v1/catalog──▶ Worker ──Firestore REST──▶ Firestore (emulator or a separate test project)
```

## Authenticated app features

Version 3.1 exposes two lists at `GET /v1/catalog`. `operations` contains scoped API-key actions and reads. `accountEndpoints` describes Firebase user sessions, public contact submissions, file uploads and event-day checkout. Session endpoints derive the account from its verified Google Firebase ID token. Send a UUID in `Idempotency-Key` when writing an account profile, claiming a team link, updating a push installation or submitting a vendor request.

The app reads `androidRegistrationApi` from `settings/push`. The new Worker advertises it after deploying its account endpoint. Existing Android installations can keep their Firestore registrations. To withdraw that endpoint, first ship a Worker configuration publishing the flag as false while keeping registration available for existing sessions.

## Catalog 3.0 (2026-11-22, live)

The redesigned app's actions: 183 operations (68 reads, 115 writes), in `src/v2/` (one module per area, registered into
`WRITE_DEFS` by `src/v2/index.ts`). Writes notify people like the app's `notify()` (`src/notify.ts`). Gate A runs
`tests/api.mjs` plus `tests/api-v2-{tasks,events,farm}.mjs` (`npm run test:api`); the live check is
`tests/api-remote.mjs`. The message for Instinct is `docs/instinct-handoff-3.0.md`. The table below lists the first
operations only; `GET /v1/catalog` is the full list.

## Endpoints

| Method | Path | Operation | Scope |
|---|---|---|---|
| GET | `/v1/health` | health and catalog version (no auth) | |
| GET | `/v1/catalog` | the versioned catalog (no auth, static) | |
| GET | `/v1/me` | `me.whoami`: the caller's own identity, role and effective scopes; no parameters, no other people, no key value | `me:read` |
| GET | `/v1/people?q=` | `people.search`: candidates, never a guess | `people:read` |
| GET | `/v1/tasks?assignee=&date=&done=&limit=&cursor=` | `tasks.list` | `tasks:read` |
| GET | `/v1/tasks/{id}` | `tasks.get` | `tasks:read` |
| POST | `/v1/actions/tasks.create` | `tasks.create` (Idempotency-Key) | `tasks:create` (+`tasks:assign` to assign someone else) |
| POST | `/v1/actions/tasks.assign` | `tasks.assign` (Idempotency-Key) | `tasks:assign` |
| POST | `/v1/actions/tasks.complete` | `tasks.complete`: done by the caller (Idempotency-Key) | `tasks:complete` |
| POST | `/v1/actions/tasks.reopen` | `tasks.reopen` (Idempotency-Key) | `tasks:complete` |
| GET | `/v1/shopping?bought=&category=&limit=` | `shopping.list`, open items by default | `shopping:read` |
| POST | `/v1/actions/shopping.add` | `shopping.add` (Idempotency-Key) | `shopping:write` |
| POST | `/v1/actions/shopping.setBought` | `shopping.setBought` (Idempotency-Key) | `shopping:write` |

The catalog in [src/catalog.ts](src/catalog.ts) is the source of truth. The same specs validate requests,
so the catalog can't drift from the server.

## How it works

- **Auth** ([src/auth.ts](src/auth.ts)): `Authorization: Bearer <key>`. The server stores only SHA-256
  hashes (`API_CREDENTIALS`) and compares them in constant time. Each key is bound to its own list of
  actors. `X-Actor-Id` can only choose from that list. Roles and scopes come from the registry in code,
  never from the request.
- **Writes** ([src/ops.ts](src/ops.ts)): the idempotency record, the task and its `activity` entries go in
  one Firestore transaction. The record has a create precondition, so racing requests with the same key
  can't both write. The record is keyed by credential, actor, operation and key, and it stores a canonical
  payload hash and the response.
  - Same key and payload: replay.
  - Same key, different payload: 409.
  - Unknown commit outcome (no answer, a 5xx, or a 2xx whose body never arrived): the commit is not sent
    again. The record is read back, and if it's missing or can't be read the call returns
    `OUTCOME_UNKNOWN`, which claims neither success nor failure. Resending with the same key is safe.
  - Every write ends with a read-back, and `verified` says whether the stored task matches what was sent.
    If the write is stored but the read-back itself fails, the call still succeeds, with `task: null`,
    `verified: false` and `readBack: "unavailable"`.
- **People search** ([src/ops.ts](src/ops.ts)): names are compared after normalization, so the team is
  read and matched in the Worker. The query filters `status` and `role` in Firestore, one team role at a
  time, in pages of 500 by document name, so guests are never read. One search reads at most 2,000 active
  profiles per role. Past that the response has `complete: false`, and a single candidate is reported as
  ambiguous.
- **Same shape as the app**: a created task has exactly the fields `addTask()` in `src/app/store.ts`
  writes, so the app and its Rules accept it. The test suite checks this with the real Rules.
- **Manager-only tasks**: they are invisible (404) to staff. Their titles never go into `activity`, which
  avoids the leak that `logActivity` + `taskText` has in the app today.
- **Google auth** ([src/firestore.ts](src/firestore.ts)): the Worker signs the service-account JWT with
  WebCrypto (RS256), exchanges it for an access token, and caches it in memory until 60 seconds before
  expiry. It uses no firebase-admin and no gRPC. Tokens and keys are never logged.
- **Quota**: a Firestore 429 becomes a clean `429 QUOTA_EXCEEDED` with `Retry-After` set to Pacific
  midnight, and nothing is half-written.
- **Logs**: one JSON line per request for `wrangler tail`: request id, actor, operation, status, wall ms
  and token source (`fresh`/`cache`/`emulator`).

## Run locally (Stage A)

```bash
npm run test:api      # gate A: starts the Firestore emulator and wrangler dev, runs tests/api.mjs
```

For manual work: copy `.dev.vars.example` to `.dev.vars` (git-ignored), create keys with
`node api/scripts/new-key.mjs cred-local actor-demo-owner`, and run `npm run dev` in one shell and
`npm run api:dev` in another.

## Gate A results (local, 2026-11-12)

`npm run test:api`: **80 passed, 0 failed.** The suite covers:

- health and catalog
- auth: 401, scope 403, `X-Actor-Id` spoof 403 with no write, unknown actor
- validation: unknown fields, relative or impossible dates, missing or non-UUID key
- idempotency: replay, cross-credential isolation, 409 with no write
- read-back and same-transaction activity
- pagination: 60 tasks in pages of 25 = 25/25/10, each task exactly once, cursor bound to its filters
- ambiguous name search
- 5 parallel identical requests: one task
- lost acknowledgement: reconciled
- commit that never arrived: `OUTCOME_UNKNOWN`, and a retry writes once
- commit applied but the response body lost mid-read: reconciled, and `OUTCOME_UNKNOWN` when the record
  can't be read either
- commit acknowledged but the read-back failed: reported as stored and unverified, not as an error
- people search with 1,100 guests ahead of the team, staff across two pages, and more staff than one
  search reads (`complete: false`)
- simulated quota: 429 with `Retry-After`
- app compatibility through the Rules, and `api_idempotency` unreadable by clients
- JWT signature verified by a mock token endpoint: one exchange, then cache
- no secrets in logs
- production project locked unless `PRODUCTION_APPROVED` names it; each case runs on its own port and must
  be answered by its own worker

Wall time measured from the client, local `wrangler dev` plus emulator, 20 sequential calls each:

| operation | mean ms | p95 ms |
|---|---|---|
| tasks.create (with assignee, read-back) | 8.2 | 11.5 |
| tasks.list (20 items) | 4.6 | 6.4 |
| tasks.get | 3.1 | 4.7 |
| people.search | 3.9 | 5.0 |
| tasks.create, 10 in parallel | 34.4 | 42.9 |
| tasks.create, 5 in parallel with the same key | 4127 | 4147 |

These numbers prove the logic, not production latency. The emulator is local, and its lock handling makes
same-key races slow (around 4 s, then all five resolve to one task). Real CPU time can't be measured
locally. That needs Stage B.

## Stage B results (deployed, real Firestore, 2026-11-12)

The Worker runs on `workers.dev` against the `havat-ravve` Firestore with service account
`api-worker@havat-ravve.iam.gserviceaccount.com`, which has only `roles/datastore.user`.

- Its JSON key went straight from `gcloud` into `wrangler secret put GCP_SERVICE_ACCOUNT` and the local
  file was deleted.
- The plain API keys live only in `api/.dev.vars.stage-b`, which is git-ignored. The Worker holds only their
  hashes.

`tests/api-remote.mjs` (`npm run test:api:remote`, env in its header): **33 passed, 0 failed.**

- Auth: 401 and 403.
- Real Google OAuth: JWT signed in the Worker, then the token is cached.
- People search finds the real owner and never guesses.
- Create covers the exact app shape, `created`/`assigned` activity in the same commit, replay, 409 with no
  extra task, and a real assignee.
- Unknown assignee: 400.
- Assign and no-op assign. Staff can't assign and doesn't see `managersOnly`.
- Pagination, and every filter combination.
- Cleanup: every tagged task, its activity and this credential's idempotency records are deleted, and the
  run checks none are left.

Client wall time from Tel Aviv (Cloudflare LHR → Firestore):

| operation | p50 ms | max ms |
|---|---|---|
| tasks.get | 151 | 219 |
| tasks.list | 156 | 226 |
| tasks.list, filtered | 153 | 161 |
| people.search | 180 | |
| tasks.create (transaction + read-back) | 393 | 845 |
| tasks.assign | 529 | |
| first call of an isolate (fresh Google token) | 533 | |

Worker CPU from `wrangler tail` (sampled):

| request | CPU |
|---|---|
| health, catalog | 0–1 ms |
| reads with a cached token | 1–2 ms |
| create, assign | about 5 ms, one at 11 ms |
| first request of an isolate (RS256 signing for a fresh token) | **7–9 ms** |

The fresh-token case is close to the Free plan's 10 ms limit. It happens once per isolate per hour. If
it starts to trip, share the token between isolates (Workers KV, about 24 writes a day).

**Indexes.** Production needed three composite indexes, now in `firestore.indexes.json` and built:
`assignee.uid` + `createdAt` desc, `dueDate` + `createdAt` desc, `managersOnly` + `createdAt` desc.
Combinations use Firestore index merging with the existing `done` + `createdAt` index.

**IAM propagation.** For roughly the first 20 minutes after the role binding, some requests got
`PERMISSION_DENIED` intermittently. It then cleared by itself.

## Catalog 2.0.0 (2026-11-12): the whole app

`GET /v1/catalog` lists **86 operations**. The assistant needs nothing else.

**Reads**
- `farm.overview`: one call for "what's going on". It covers open, urgent, today's, overdue and my tasks,
  the shopping list and upcoming events. Managers also get new and approved visits, payments waiting
  (donations, tickets, tabs), the notification queue, today's calendar and people waiting for approval.
- `settings.get`.
- `<resource>.list` / `<resource>.get` for every collection: templates, places, profiles, roleInvites,
  joinCodes, events, eventVendors, eventProducts, tickets, visits, donations, vendors, tabs,
  notifications, calendar, activity.
  - Each takes filters, a date range where it fits, a cursor, and `countOnly`.
  - Base64 images become `hasPhoto`/`hasImage`, and ticket QR secrets never leave the server.
- Tasks, shopping and people search as before.

**Writes**

Every action the app has:

| area | actions |
|---|---|
| tasks | edit, done note, delete; create gains note, place and manager-only |
| recurring templates | create, update, delete |
| shopping | edit, delete |
| places | add, update, delete |
| people | role, block/unblock, notes, pre-assign a role by email |
| events | create, update/publish, delete, vendors, stall products |
| tickets | order payment, cancel order, single ticket payment or cancel |
| stall tabs | open, add item, remove item, settle |
| visits | approve/reject (calendar entry + notifications closed) |
| donations | payment (closes its notification), receipt sent |
| vendors | create, update, delete |
| other | notifications handled; calendar create, update, delete; settings update |

Each write does exactly what the app's function does, including the activity text. The source names the
function. It runs in one transaction, needs an Idempotency-Key, and is read back (`verified`).

Not exposed:
- QR scanning at the gate (that's on-site, in the app).
- Uploading images and files.
- Editing the website's content (cms).
- Creating join codes.

**Permissions** mirror `firestore.rules`, role by role:
- Staff can't search people, assign others, or read visits, donations, profiles, notifications, the
  calendar or failures.
- Only managers settle tabs or mark payments.
- Only the owner touches owners or makes managers.
- Nobody changes their own role or blocks themselves through the API.

**Leaks closed**
- The app writes the real title of manager-only tasks into the activity log, which staff can read.
  Through the API, staff get those entries with generic text.

**Concurrent edits**
- Every update and delete accepts `ifUpdatedAt`. If the record changed since it was read (for example
  in the app), the answer is `409 STALE_WRITE` and nothing is overwritten.
- Only the fields sent change, so the app's other changes are kept.
- The action and its activity entry are one commit.

**Keys**
- `api/scripts/keys.mjs` manages keys: `add`, `rotate [--grace-minutes N]`, `end-grace`, `revoke`,
  `restore`, `--expires`, `push`.
- A new key is never printed. `--deliver clipboard` (for pasting into a vault) or
  `--deliver env:<file>:<VAR>` (a git-ignored file, mode 600).
- During a rotation's grace period the old key still works, and the log marks it
  (`keyVersion: previous`), so you can see when the client switched. `end-grace` + `push` cuts it off.
- `push` uploads the whole registry and refuses an empty one.
- The registry holds hashes only, in `api/.keys.local.json`, which is git-ignored.
- A revoked or expired key gets 401.

### מפתח אינסטינקט למתנדב

1. בקונסולת הבעלים `/admin`, נכנסים ל**מפתחות API** ובוחרים **מפתח חדש**.
2. נותנים למפתח שם שאפשר לזהות ביומן, בוחרים את המתנדב בשדה **פועל בשם**, ובוחרים **מתנדב**. המפתח משויך ל־`user:<uid>` של אותו אדם.
3. מעתיקים את המפתח כשהוא מוצג ושומרים אותו בכספת של אינסטינקט. ביומן אינסטינקט רואים את שם המפתח בבקשות מזוהות, כולל דחיות הרשאה. חריגות מכסה וקצב נרשמות ביומן התקלות בתדירות מוגבלת.
4. כדי להפסיק את הגישה, פותחים את המפתח ובוחרים **ביטול המפתח**. השינוי נכנס לתוקף בדרך כלל תוך כדקה וחצי בגלל Cloudflare KV והמטמון של השרת.

התבנית מאפשרת למתנדב לקרוא משימות, ליצור ולסמן אותן כבוצעו, להוסיף לרשימת הקניות, לרשום נוכחות לעצמו ולקרוא הודעות צוות. פעילות הדוכן והכרטיסים מוגבלת להרשאות הקריאה של תפקיד המתנדב. הרשאות לפרויקטים ולתור הטיפול של מנהלים בתבנית כפופות לתפקיד, והתראות אישיות של המתנדב נגישות דרך `me:read`.

### Scope compatibility

Keys with no `scopes` continue to follow their actor’s current role. Explicit lists are intersected with that role. When loading a legacy limited key, the Worker expands scopes that formerly included deletion, blocking, urgent broadcasts, notifications, or another person’s presence to the corresponding grants it already had. The console stores new and changed lists as `scopeVersion: 2`. A legacy broadcast grant can still reach outside audiences until the key’s scopes are edited. In the detailed editor, select `notify:all` together with `broadcasts:write` to keep that reach. `notify:team` allows direct notifications only to team members.

### Messages and activity

`broadcasts.send`, `broadcasts.resend` and `notifications.send` include the sender when they match the selected audience or recipient list. The copy starts unread, and phone push follows the person's preferences and registered devices. Existing API clients can still pass `includeSelf` with either value. It has no effect.

Send responses distinguish `accepted` (the operation was processed), `created` (in-app notification records written, including refreshed copies on resend), and `queued` (push jobs written). When jobs are queued, `pushState` indicates whether the Worker is enabled, paused, or off for phone push. An acknowledged job does not establish that a phone displayed an alert.

| App write area | Activity record |
| --- | --- |
| Broadcasts | Send, resend and delete under `message`. Send includes audience, recipient count, urgency and up to 80 characters only for the whole-team audience. Deletion includes the broadcast ID. |
| Tasks and shopping | Changes to tasks, recurring templates, places, shopping items and trips use the task, place and shopping history. Manager-only tasks and template administration use `task_private`. |
| Projects | Project and step changes use `project`, visible to managers and owners. |
| Farm calendar | Presence and team calendar changes use `calendar`. Manager-only calendar items use `calendar_private`. |
| Events and event day | Event, product, file, staffing, scan, ticket, tab and payment changes use the event or record history. Payment confirmation metadata goes to the managers’ inbox history. |
| Vendors | Vendor profiles, access, responses, arrival, feedback, reminders and requests record the operation and relevant ID. Invite codes and the contents of feedback stay in their source records. |
| Management and invites | Visits, donations, roles, invitations, settings and inbox actions have records by category. Inbox metadata is visible to managers and owners. |
| Personal settings | Profile, photo, welcome, update consent and push settings changes emit an event code, account ID and timestamp in `account_activity`, visible only to owners in the console data browser. |
| Notification delivery and technical writes | The initiating business action supplies the activity for generated notifications, outbox jobs, counters and linked documents. Read/seen receipts, cache synchronisation and automatic photo refresh are delivery or maintenance state. |

API action activity commits with the domain write. Personal `notifications.send` writes an owner-only activity row with the actor, time, kind, recipient count and send status in the same transaction as the notifications. The existing owner-only request log keeps the send counts and request outcome. Both logs exclude title, body, links and recipient identifiers. Console key changes use the owner audit log. The app writes team activity directly to Firestore. The API request log describes requests received by the Worker.

**Limits**
- Workers Rate Limiting: 240 requests a minute per key, and 30 failed authentications a minute per IP.

**Failures**
- 5xx, `OUTCOME_UNKNOWN`, rate-limit and quota events are written to `api_failures`.
- `system.failures` (managers) lists them, so the assistant can check daily and alert on WhatsApp.

**Formats**
- Every parameter states its format and time zone: date `YYYY-MM-DD`, datetime `YYYY-MM-DDTHH:mm`,
  time `HH:mm`, all Israel time.
- Stored timestamps are ISO UTC.

**Test data:** `api/scripts/fixtures.mjs create|delete` makes marked tickets, a donation and an
inactive join code (what only guests create in the app), then removes them along with their activity.

**Found while merging:**
- Some indexes the app uses were missing in production, for example `activity` `refId` + `at`. They have
  now been created.
- The deploy runs `firebase deploy --force`, which deletes production indexes missing from
  `firestore.indexes.json`. Every index in production is now in the file.

**Tests**
- Gate A: **250 passed**. It covers every operation, a negative permission matrix for staff (14 reads
  and 17 actions refused, with nothing written), activity redaction, stale writes, failure consistency,
  revoked and expired keys, rate limits, and `system.failures`.
- The app's own Rules accept every document the API wrote, in 13 collections, plus 40 activity records.
- Live against production: **93 passed**, twice. Cleanup left every collection empty again.

**CPU (Free plan, 10 ms)**
- The Google token is shared between isolates through KV (`TOKEN_KV`), so it's signed about once an
  hour, not per request.
- A read is about 5 ms. `farm.overview` (10 queries) is 5–19 ms, above 10 ms on a new isolate.
- Cloudflare refused none of these. If it starts to (error 1102 in the dashboard), the options are
  fewer overview queries or the paid plan, which needs Meni's approval.

## Catalog 1.1.0 (2026-11-12)

- **Real person:** the assistant's key is bound to Meni's own profile (`user:<uid>`, kept in the
  `API_CREDENTIALS` secret, not in git).
- **New operations:**
  - `tasks.complete` and `tasks.reopen` write what `setTaskDone()` writes.
  - `shopping.list`, `shopping.add` and `shopping.setBought` write what `addShopping()` / `setBought()`
    write, including the activity text and the 24-hour `expireAt`.
- **Staff:** can complete, reopen and use the shopping list. They can't search people or assign others.
- **Tests:**
  - Gate A: **111 passed**. It covers user actors (manager, staff, blocked, guest, missing), completion,
    shopping, and the Rules accepting the API's shopping items.
  - Live against production: **44 passed** twice, with full cleanup.
- **Index:** a new `shopping` index, `category` + `createdAt` desc, built in production. It needed a few
  minutes after READY before merged queries stopped failing.

## Gate B: the assistant calls the API (proven 2026-11-12)

Instinct holds the key in its own vault (the "Agent's computer" item, scoped to this host) and calls the
API with `Authorization: Bearer`.

- Read: `GET /v1/tasks` → 200.
- Write: `tasks.create` → 201 with `verified: true`. Resending with the same Idempotency-Key → 200,
  `replayed: true`, same `taskId`.
- Firestore checked directly: exactly one task, written as the synthetic owner, with one `created`
  activity entry and one idempotency record under `cred-assistant`. All three were deleted afterwards.

Gotcha: Cloudflare blocks Python urllib's default User-Agent on `workers.dev` with a plain-text
`403 error code: 1010` before the Worker runs. The catalog's `conventions.userAgent` tells clients to name
themselves.

## Files in R2 and the Resend email fallback (2026-11-21, code only, not deployed)

New routes, apart from the assistant API (whose endpoints are unchanged):

- `POST /v1/files?kind=avatar|task|shopping|place|event|eventfile|stall`: the file bytes, `Content-Type` image/jpeg, image/webp
  or image/png (application/pdf for `eventfile`), `Authorization: Bearer <Firebase ID token>` of the signed-in person.
  The token is verified with WebCrypto against Google's securetoken keys (`src/idtoken.ts`). The person must have an active
  profile, and the kind follows firestore.rules: avatar anyone, task/shopping/place the team, event/eventfile managers,
  stall a vendor or a manager. Images up to 3 MB, PDFs up to 10 MB, content checked by its first bytes. Answer:
  `201 { url, key, size, type }`. CORS only for the app's origins (production, preview channels, localhost).
- `GET /v1/files/<kind>/<uid>/<32 random chars>.<ext>`: served from `FILE_BUCKET`, cached a year, `nosniff` and a sandbox CSP.
  A link is as private as the document that holds it (192 random bits), like a Firebase Storage download link.
- Optional vars: `FILES_PUBLIC_BASE` (the host in returned links, for a custom domain later).

Email (`src/email.ts`): Resend is used when `RESEND_API_KEY` and `RESEND_SENDER_EMAIL` are set, for a send Brevo refuses
(rate limit, credits, account, outage), for every send after `BREVO_DAILY_LIMIT` (290) Brevo sends in a UTC day, and when
Brevo is not configured. A bad address is never retried elsewhere; an unanswered Brevo request moves only on the last
attempt. A job that moved to Resend stays there with the same idempotency key. The outbox job records `provider` and
`failover`. `EMAIL_SELF_TEST=resend-once` sends one sample through Resend to the sender address.

Tested locally (`npm run test:api`, 364 of 364): 25 file checks against the Auth emulator and local R2, 7 RS256 checks
against a local key set, 9 fallback checks against mock Brevo and Resend. Browser proof:
`npx firebase emulators:exec --only firestore,auth --project demo-havat-ravve "bash scripts/proofs/files-proof.sh"` (5 of 5).

## Not proven yet

- **Managers and staff**: each needs their own key bound to `user:<their uid>`, and their own assistant.
  Only Meni's key exists so far.
