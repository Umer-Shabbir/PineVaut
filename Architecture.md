# ARCHITECTURE.md

> How PineVault is built. Pairs with `DESIGN.md` (why / what) and `AGENTS.md` (how to work on it).

---

## 1. Overview

PineVault is a backend-mediated storage coordinator. A React PWA talks only to our Express API. The API owns identity, authorization, the virtual file tree, and all Google Drive credentials. Heavy storage work is pushed onto a Postgres-backed job queue and executed by an in-process job runner (same Node process as the API) that calls the Google Drive API directly to move encrypted data in and out of the pooled Google Drive accounts.

```
React PWA
   │  (app session cookie + opaque node references)
   ▼
Express API + job runner (one Node process) ──► PostgreSQL (Neon, free tier)
   │                                                (index: users, accounts, nodes, chunks,
   │                                                 locations, quotas, jobs; pg-boss queue
   │                                                 lives in the same database)
   ▼
googleapis client ──► Google Drive: you / spouse / kids / ...
(chunk, encrypt, replicate — app-level pooling via chunk_locations, §4)
```

The whole system is designed to run **without Docker**, on free-tier hosting: one Node.js web service (API + job runner combined — see §9) and one managed Postgres database (Neon). There is no separate worker process, no Redis, and no `rclone` daemon — see the decision rationale in §9. Because the free web-service tier can idle-sleep, the design tolerates the process restarting between requests rather than assuming a permanently always-on host.

---

## 2. Components

**React PWA (`frontend/`).** File browser, upload UI, admin dashboard (members, quotas, account health). Holds an app session only; never sees Drive tokens. Talks to the API over HTTPS. PWA capabilities — installable, offline shell + cached metadata, queued uploads — are **built** (`vite-plugin-pwa`, `frontend/vite.config.ts`). Offline means "the app opens and shows metadata and queues uploads" — not "gigabytes of files available offline."

**How offline is done, and the one rule that shapes it.** The service worker precaches the *shell only* — seven static files, and **not one byte of anybody's data**. It is given no `runtimeCaching` rule at all and navigations to `/api` are denied the shell, so there is no mechanism in it that could cache an API response.

That is deliberate and it is the restrictive choice (`AGENTS.md` §12). Cache Storage is scoped to the **origin, not the session**: a response cached while one member is signed in is still there, and still servable, after they sign out and somebody else in the household signs in on the same browser — and a service worker outlives the page, so it is the worst place to try to reason about whose data it is holding. That would be cross-member data access, which golden rule §2 #4 exists to prevent.

So the two offline capabilities live in app code instead, where a user id is in scope:

- **Cached metadata** (`frontend/src/lib/offlineMetadata.ts`) is keyed by the signed-in member's id and cleared on sign-out — including when the sign-out request itself fails, because "their file names stop being readable on this device" is the half of that promise which needs no network. A member swapped *without* a sign-out (somebody signs in at `/login` and the cookie changes underneath) is caught by comparing the id the server returns against the id the cache belongs to; that works because **you cannot sign in offline**, so the switch always arrives with a successful `/api/me`. Cached metadata is used only when the request never reached the server (`OfflineError`, `frontend/src/api/client.ts`) — never on a `401`, which would render a revoked session as signed in.
- **Queued uploads** (`frontend/src/lib/offlineUploadQueue.ts`) hold the file and its destination in IndexedDB and start a real upload on reconnect, scoped to the member who queued it.

*Deviation from what this section previously said, recorded rather than left to disagree with the code:* it named **Workbox Background Sync** for uploads, and that is the wrong tool here. Background Sync replays individual failed requests; a PineVault upload is a tus session — a `POST` that creates the upload, then `PATCH`es carrying bytes (§3) — so replaying one failed `PATCH` out of sequence, without the file, cannot resume anything, and the request body is a stream the sync queue cannot store. Holding the file and starting a fresh (and then genuinely resumable) upload is the honest equivalent.

**Not cached anywhere, by any mechanism:** `/api/download/*`. File plaintext does not belong in a browser cache.

*The app icon is a deliberate placeholder* (`frontend/public/pwa-{192,512}.png`): a plain accent-green rounded square, generated so the app is installable. Nothing in the three docs specifies an icon and `Screens.md` tells the auth card to "resist adding a pine tree or any mark", so a logo would be invented identity rather than a technical choice. Confirmed as a knowing placeholder on 2026-07-27 — recorded here so it doesn't become the brand by default just because nobody revisited it.

**Express API (`backend/`).** Identity auth (Better Auth), the Google OAuth token broker, the file-tree/quota/member APIs, and the resumable upload endpoint. Thin route handlers delegate to services. Enqueues background jobs; does not do heavy I/O inline.

> `frontend/` and `backend/` are two independent projects that share no code. Their only contract is the HTTP API (§8). Types are defined separately on each side and kept in sync by hand against this document.

**Job runner (in-process).** Consumes pg-boss jobs inside the same Node process as the API: chunk files, encrypt, replicate across accounts, call the Drive client for transfers, remove orphaned copies when a node is deleted, empty a departing Drive before it leaves the pool, and run the scheduled maintenance in §8. Not a separate deployable — see §9 for why. It is started from `backend/src/index.ts`, which is also where the processors are injected into `backend/src/jobs/queue.ts`; the queue module itself imports neither Drive nor file-tree code, which is what keeps the import graph acyclic. A queue that fails to start doesn't stop the API serving — browsing, downloads and the admin screens are unaffected, and uploads report the reason instead of hanging (as does removing a Drive from the pool, which refuses rather than claiming a departure nothing would carry out).

**PostgreSQL (Neon, free tier).** The index / source of truth for metadata: users, linked Google accounts (with encrypted tokens), the virtual file tree, chunk map, chunk→account locations, quotas, and job records. Accessed via Drizzle. Hosted on [Neon](https://neon.tech)'s free tier — a managed, serverless Postgres with no server for us to run or patch (see §9 for why Neon specifically).

**pg-boss (Postgres-backed queue).** Job queue with retries, exponential backoff (needed for Google rate limits), scheduling, and progress tracking surfaced in the UI — implemented as a library on top of the same Postgres database (its own schema), not a separate service. Replaces Redis + BullMQ: a free host that can idle-sleep has no good place to run a persistent Redis instance, and running one more managed service for free adds a dependency for no benefit once the queue can live in the database we already have. Configure it in polling mode (don't depend on Postgres `LISTEN`/`NOTIFY` firing reliably) so it stays correct behind Neon's connection pooler.

**Google Drive client (`backend/src/drive/client.ts`, `googleapis`).** The official Google APIs Node.js client, called directly from the job runner — no daemon, no external binary, no Docker. It never touches the database: callers hand it decrypted tokens and take back whatever needs persisting (a refreshed access token arrives via a callback, re-sealed by `backend/src/services/storage.ts`), which is what keeps `db` out of the one module that handles bearer tokens. It replaces `rclone rcd`: the app already implements its own pooling and replication at the application layer (the `chunk_locations` table, §4), so rclone's `union` remote was redundant, and its `crypt` layer was unused (encryption is done in-app, §6). Each Google account's token is decrypted, used to mint short-lived access tokens, and used to call the Drive API directly. Rate-limit handling (backoff + retry) is implemented in this client wrapper (golden rule §2 #8 in `AGENTS.md`) since there's no longer an rclone layer to own it.

---

## 3. Request & data flow

**Read (download a file):**
1. Client requests node `X` with its session cookie.
2. API authorizes: does this session's user own / have access to node `X`? (Golden rule #2.) If not → 403.
3. API looks up the chunk map and locations for `X`.
4. API (or the job runner, for large files) fetches the encrypted chunks via the Drive client, decrypts (server-side keys, model 2 — see §6), reassembles, and streams plaintext back. In the end-to-end variant (model 3) the API streams ciphertext and the client decrypts.

**Write (upload a file):**
1. Client performs a resumable (tus) upload to the API.
2. API checks the user's quota against the shared pool — and the target space's own allowance, if it has one (§4 `spaces`) — *before accepting a single byte*; rejects if over, naming which limit ran out.
3. API records the node (`pending`) and a `queued` job row, then enqueues an upload job once the bytes have landed. The node being `pending` is what makes the quota claim real: `used_bytes` counts `pending` files, so two large uploads started at once can't both be told there's room.
4. The job runner chunks the file, encrypts each chunk under its own derived key (§6), chooses target accounts (most free space, not already holding that chunk), and writes copies via the Drive client.
5. The job runner records `chunks` and `chunk_locations` rows and charges the pooled accounts, in one transaction; marks the node `ready`; logs the upload to `activity_log`; deletes the received file from the scratch disk.

A job that fails partway takes back whatever it already wrote to Drive, marks the node `error` and the job `failed` with a plain-language reason, and still deletes the scratch file. An `error` node is excluded from the used-bytes sum, so the reservation is released either way, and the row survives so the member can retry it from their tray.

**Delete:** the node's chunk locations are read *before* the delete (the `chunks` cascade would otherwise take the only record of them with it), the tree rows go in a transaction, and removal of the copies from Drive — plus crediting the accounts back — happens on the queue, because talking to Google belongs nowhere near an HTTP handler (golden rule §2 #7). The credit-back uses the **ciphertext** length, matching what the upload charged: `collectStoredLocations` adds the GCM tag onto `chunks.size_bytes` (which is plaintext) for exactly that reason.

**Removing a member** (`DELETE /api/members/:id`, `backend/src/services/members.ts`) is the same shape at the scale of one person: their whole tree and all of their spaces are deleted, and every copy their files had on the pooled Drives is queued for removal. Their files going with them is the decision, not a side effect — there is nobody to inherit a departed member's tree, and leaving it would keep charging the pool for files nobody can reach. `nodes.owner_user_id` and `spaces.owner_user_id` are both `ON DELETE RESTRICT` against `users`, and `users` cascades from Better Auth's `user`, so this is the *only* path by which a member's files can be destroyed — which is what that restrict is for.

Two refusals in front of it. The household must keep at least one admin. And a member who linked a Drive that is still in the pool cannot be removed at all: that Drive holds copies of *other* members' files, so it has to leave through §7's evacuation first (`Screens.md` Screen 12), which takes time and can legitimately be refused for lack of room. Hiding that behind a confirmation about somebody's account would be dishonest, so the removal names the Drive and stops.

*That second refusal was reviewed and kept on 2026-07-27,* against the alternative of cascading straight into the evacuation. Two deliberate steps won: cascading would make removing a person asynchronous, still able to fail hours later for lack of room, with their row lingering in the roster meanwhile.

---

## 4. Data model

PostgreSQL via Drizzle. Column names `snake_case`. This is the heart of the system — the mapping tables make pooling *and* redundancy work.

**`users`** — family members.
`id` (**text**, pk — see id-type note below), `role` (`admin` | `member`), `quota_bytes` (per-user allowance against the shared pool), `must_change_password` (see §5), `created_at`. `email`/`display_name` are deliberately **not** duplicated here — read them by joining Better Auth's `user` table on `id`, per this section's closing note. `used_bytes` is likewise not a stored column: it's always derived as `SUM(nodes.size_bytes)` for that owner (`file` nodes, `ready`+`pending` state), so there's no second counter that can drift from the tree itself.

**`google_accounts`** — each linked Drive contributing storage.
`id` (uuid, pk), `owner_user_id` (fk → users), `google_email` (**unique** — see below), `refresh_token_encrypted`, `access_token_encrypted` (nullable, short-lived), `token_expires_at`, `total_bytes`, `used_bytes`, `status` (`active` | `revoked` | `error` | `leaving`), `linked_at`.

*`leaving` was added in migration `0004`* — a Drive whose removal has been started and whose copies are still being re-replicated elsewhere (§7 "departure"). It is not only a label for `Screens.md` Screen 10's fourth pill: the allocator writes only to `active` accounts (`chooseTargets`, `backend/src/services/storage.ts`), so marking a departing Drive is what stops fresh copies landing on it while it is being emptied — otherwise every upload that happened to pick it would hand the evacuation more work to undo. `beginAccountRemoval` sets it before queueing the job and puts it back to `active` if the queue can't be reached, so the status never claims a departure that nothing is carrying out. The scheduled `token-check` skips these deliberately: a Drive on its way out has no grant worth worrying about. Rows are written only by the admin-only OAuth linking flow (§5, `backend/src/services/accountLinks.ts`); both token columns hold AES-256-GCM ciphertext sealed with the master key from the environment (`backend/src/lib/crypto.ts`), never plaintext. `total_bytes`/`used_bytes` come from Drive's `about.get` at link time.

*A consequence of that last sentence worth stating outright, because getting it wrong produces a plausible and badly wrong number:* `used_bytes` **starts at the owner's own Drive usage** — their photos, their documents — and grows from there as we charge chunk copies to it. It is the right figure for capacity ("how full is this Drive"), and the wrong one for anything about *our* data. What PineVault actually holds on a Drive is only ever derivable from `chunk_locations`, which is how `backend/src/services/accounts.ts` computes the `storedBytes` the removal flow reports and checks against. The frontend's `PoolAccount.status` (`frontend/src/types/accounts.ts`) says `expired` where this column says `revoked` — the API layer (`backend/src/routes/accounts.ts`) maps `revoked` → `expired` in the response DTO; the two sides don't share an enum (`AGENTS.md` §2 #10).

`google_email` carries a unique index (`google_accounts_email_idx`, migration `0001`) — *added when the linking flow was built, and unlike sibling-name uniqueness on `nodes` this one genuinely belongs in the DB.* One Google Drive can only be one member of the pool: a second row for the same Drive would double-count its capacity and let the allocator put both "copies" of a chunk on the same physical account, silently voiding the redundancy guarantee in §7.

**`spaces`** — *not in the original data model; added with the member-facing spaces feature (`DESIGN.md` §3, §4.5).* A member's own named subdivision of their quota.
`id` (uuid, pk), `owner_user_id` (fk → users, `ON DELETE RESTRICT`), `name`, `allowance_bytes` (**nullable**), `created_at`, `updated_at`.

`allowance_bytes` is nullable on purpose: NULL means "no sub-limit — bounded only by the member's overall allowance", which is exactly the pre-spaces behaviour and the state every member's starter space is created in. The invariant enforced in `backend/src/services/spaces.ts` is that the *capped* spaces never sum past `users.quota_bytes`; an uncapped one needs no such rule because the quota check runs beside it either way. Name uniqueness per owner is a service-level check for the same reason as `nodes` below — it compares case-insensitively, which a plain unique index would not.

The two limits are evaluated together in `checkRoomFor` (`backend/src/services/spaces.ts`) and the *tighter* one is reported, so a refused upload names the limit that actually stopped it. Nothing about a space touches the pool: it is bookkeeping over the member's own tree, which is what keeps pooling invisible to members (`DESIGN.md` §5).

**`nodes`** — the virtual file tree (files and folders).
`id` (uuid, pk), `parent_id` (fk → nodes, nullable for roots, `ON DELETE CASCADE` — deleting a folder deletes its descendants at the DB level), `space_id` (fk → spaces, **not null**, `ON DELETE RESTRICT`), `owner_user_id` (fk → users, `ON DELETE RESTRICT`), `name`, `type` (`file` | `folder`), `size_bytes`, `mime_type`, `state` (`pending` | `ready` | `error`), `created_at`, `updated_at`. Sibling-name uniqueness is enforced in `backend/src/services/nodes.ts`, not a DB constraint (a unique index can't treat NULL `parent_id` — the root level — as one group, since Postgres unique indexes treat every NULL as distinct).

Since `space_id`, `parent_id IS NULL` means "at the root of that space", not "at the root of everything the member owns", and sibling-name uniqueness is scoped to `(owner, space, parent)`. `ON DELETE RESTRICT` on `space_id` is what makes "a space must be empty before it can be deleted" (`DESIGN.md` §4.5) a database guarantee rather than a check two requests could race. `ON DELETE RESTRICT` on `owner_user_id` — here and on `spaces` — does the same job one level up: a member's files cannot be destroyed by deleting the person, only by the one path that means to (§3 "Removing a member"), which reads their chunk locations first so the copies on Drive can still be found. Migration `0002` backfills a starter space per existing member and moves their whole tree into it before the column becomes `NOT NULL` — the generated version of that migration would have failed on any non-empty table, so it is hand-edited and says so.

**`chunks`** — file content split into fixed-size, individually encrypted pieces.
`id` (uuid, pk), `node_id` (fk → nodes), `index` (int, order within file), `size_bytes`, `nonce` (encryption IV), `checksum` (integrity), `created_at`.
Written by the upload job (`backend/src/jobs/uploadProcessor.ts`). `size_bytes` is the **plaintext** length, so the chunk sizes add back up to the file size; `nonce` is the base64 AES-256-GCM IV; `checksum` is the SHA-256 of the plaintext, hex — an integrity check independent of GCM's own auth tag, which travels with the ciphertext on Drive (§6). The chunk id is minted in the job rather than by the database because it is an *input* to the encryption: the per-chunk key is derived from it.

**`chunk_locations`** — which physical account holds each copy of a chunk. **This table is what enables both pooling and redundancy.**
`id` (uuid, pk), `chunk_id` (fk → chunks), `google_account_id` (fk → google_accounts), `remote_path`, `created_at`.
Two+ rows per chunk = N-copy replication. Allocation = pick accounts with most free space not already holding this chunk. Rebuild = find chunks with fewer than N locations and re-replicate.

*Deviation from this section's original "path within that Drive": `remote_path` holds the **Google Drive file id**.* The Drive API addresses objects by opaque id, and a slash-separated path can't be resolved back to one without a search per lookup. Chunks live in a folder named `PineVault` that the app creates in each pooled Drive — visible to the app precisely because the app created it, which is all the `drive.file` scope (§5) ever grants.

Copies are written and the pool's books kept in `backend/src/services/storage.ts`: `google_accounts.used_bytes` is incremented by the **ciphertext** length of each copy (that is what the Drive actually spends) in the same transaction that records the rows, and credited back by that same figure when a deleted node's copies are removed. The credit is derived rather than stored — `chunks.size_bytes` is plaintext, so `collectStoredLocations` adds the GCM tag back on. Crediting the plaintext length instead drifts the books upward by the tag on every copy ever deleted, which is small and cumulative and therefore the worst kind. Allocation refuses rather than degrading when fewer than `REPLICA_COUNT` accounts have room — a file stored once looks stored but isn't survivable, so dropping quietly to one copy would void §7's guarantee with nobody noticing.

The `ON DELETE RESTRICT` on `google_account_id` is what makes an account's departure safe rather than sudden: the row physically cannot go while it still holds a copy, so "unlink this Drive" has to mean "move what it holds first" (`evacuateAccountCopies`, §7). That evacuation writes the replacement copy **before** dropping the old one — a process killed in between leaves a chunk with a copy too many, which costs a little space, where the reverse would leave one with too few.

**`jobs`** — optional mirror of queue state for a UI progress view (pg-boss, in the same Postgres database but its own schema, is the real queue).
`id`, `type`, `node_id` (nullable), `status` (`queued` | `active` | `completed` | `failed`), `progress`, `error`, `created_at`, `updated_at`.

**`activity_log`** — *not in the original data model; added to serve the admin's per-member history on the One member page (`Screens.md` Screen 14, `MemberActivityEntry` in `frontend/src/types/members.ts`).* `jobs` above is a different, narrower concern (real-time in-progress job status for the uploading member's own Activity panel) — it doesn't cover deletes and doesn't survive past a job's lifetime, so it can't serve that page, which needs upload *and* delete events, with no file name/type ever exposed.
`id` (uuid, pk), `user_id` (fk → users, `ON DELETE CASCADE`), `node_id` (fk → nodes, nullable, `ON DELETE SET NULL` — survives the node it refers to being deleted), `action` (`upload` | `delete`), `status` (`done` | `failed`), `error` (nullable), `occurred_at`. Written for `delete` synchronously (`backend/src/services/nodes.ts`) and for `upload` by the job runner when it finishes or fails a file (`backend/src/services/upload.ts`) — the extension point this note used to describe.

Better Auth manages its own `user`/`session`/`account`/`verification` tables. Our `users` table either extends or is joined to Better Auth's user record — keep app-domain fields (role, quota) in our table, identity fields in Better Auth's.

**id-type note:** `users.id` (and Better Auth's own `user`/`session`/`account`/`verification` ids) are `text`, not `uuid` as the generic "(uuid, pk)" notation above might imply — better-auth generates its own string ids at insert time rather than relying on a Postgres default, and `users.id` is 1:1 FK'd to `user.id`, so it has to match. Every other domain table (`google_accounts`, `spaces`, `nodes`, `chunks`, `chunk_locations`, `jobs`, `activity_log`) uses `uuid` with a `gen_random_uuid()` default exactly as this section otherwise describes.

---

## 5. Auth architecture

Two distinct jobs, one library, kept conceptually separate:

**Identity auth (Better Auth).** Proves a family member is who they say they are. Email/password (argon2) and/or Google social login, server-side sessions in httpOnly cookies. The admin plugin handles member management and the `admin`/`member` roles. Mounted on Express at `/api/auth/*` — **before** `express.json()`.

*First admin.* The first `admin` is seeded from the environment (`ADMIN_EMAIL`/`ADMIN_PASSWORD`/`ADMIN_NAME`, optional `ADMIN_QUOTA_BYTES`) by `pnpm db:seed` → `backend/src/db/seed.ts`. Self-signup always produces a `member`, so registering first grants nothing. The seed is idempotent: it re-asserts the `admin` role on both `user.role` and `users.role`, and never overwrites an existing password. This resolves the open question in `DESIGN.md` §7.

*Passwords chosen by somebody else.* This app cannot send email (`Screens.md` "Before you start"), so a new member's first password is generated by the server and handed over in person, and a forgotten one is reset the same way. `users.must_change_password` is set on both of those paths (`backend/src/services/members.ts`) and cleared only when that member sets their own (`Screens.md` Screen 3, `POST /api/me/password`).

While it is set, `requireSession` refuses **every** route with a distinct `PASSWORD_CHANGE_REQUIRED` (403). Only `/api/me` stays reachable, through `requireSessionAllowingPasswordChange` — the app has to be able to learn why it is being refused, and to lift the gate. Enforcing this in middleware rather than only in the browser is the point: a password that was said out loud in a kitchen should not buy API access just because the UI was bypassed (golden rule §2 #4). The column defaults to `false`, so applying migration `0003` doesn't lock out anyone who already had an account — which for everyone who signed themselves up is the truth.

Setting the password goes through Better Auth's own `changePassword` rather than writing a hash here, so the password format and argon2 settings stay owned by one place. That endpoint requires the current password, which is why Screen 3 is reached directly from logging in: the member typed it a moment ago and the browser carries it for exactly one navigation (`frontend/src/lib/pendingCredential.ts`, memory only — never storage), leaving the screen with only the two fields it specifies. It also revokes the member's other sessions, since a temporary password may have been overheard — and that rotates the current session's token, so the `Set-Cookie` Better Auth issues must be forwarded onto our own response or the member is signed out at the exact moment the screen promises to finish setting them up.

**Resource OAuth (token broker).** Getting permission to read/write each member's Drive. This is separate from login. Flow:
1. **One-time consent per account, admin-initiated.** Account linking is triggered only from the admin interface — there is no member-facing linking flow. The admin starts the link for a given Drive; the one-time Google OAuth consent (with `drive` scopes and **offline access**) is completed at Google's own consent screen by that Drive's owner during admin-run setup, yielding a refresh token. This applies whether the Drive belongs to the admin or to another family member — the account owner completes Google's screen, but the operation lives entirely on the admin side of PineVault.
2. **Server-side storage.** The refresh token is encrypted and stored in `google_accounts`. The client never receives it.
3. **Steady state.** Members just log in (identity auth). When their data is needed, the backend uses the stored refresh token to mint access tokens and calls the Google Drive API directly via the `googleapis` client. Clients hold session + node references only.

This is the **backend-mediated / token-broker** model: all Drive credentials live server-side, obtained once per account, never exposed to clients.

### How the linking flow is wired (implemented)

Two legs, both admin-only (`backend/src/services/accountLinks.ts`, `backend/src/drive/client.ts`):

1. **Start** — `POST /api/accounts/link/start` with the `ownerUserId` whose Drive is joining. Returns Google's consent URL plus the origin the result will come back from. The admin's tab opens that URL in a **pop-up**, which is what lets the app hold a real "waiting for Google" state with a way out (`Screens.md` Screen 11) instead of navigating away.
2. **Return** — Google redirects the pop-up to `GET /api/accounts/oauth/callback` (`GOOGLE_OAUTH_REDIRECT_URI`). The handler exchanges the code, reads the Drive's size, writes the `google_accounts` row, and answers with a minimal HTML page (`backend/src/lib/oauthBridge.ts`) that `postMessage`s an **outcome code** — and on success an account id — to `FRONTEND_ORIGIN`, then closes itself. That page is the one place the backend emits HTML; nothing Google returned crosses it.

Because the return leg is a browser navigation into a pop-up rather than an XHR, it is registered *above* the router's blanket `requireSession`/`requireAdmin` and authorizes inline, so every failure still renders the bridge page instead of a raw JSON error. It is protected two ways: an **HMAC-signed `state`** token (`backend/src/lib/oauthState.ts`, 10-minute lifetime, key derived from `BETTER_AUTH_SECRET` with a purpose label) that names the admin who started the link and the intended owner, **and** a live admin session that must match the `state`'s admin. A consent that completes but can't be stored (already-pooled Drive, no refresh token, unreadable quota) has its grant revoked at Google rather than abandoned.

Failures are reported as outcome codes, not exceptions, so the admin gets a plain-language dead end for each distinguishable cause: `declined`, `already_linked`, `wrong_account`, `no_offline_access`, `unreadable_quota`, `expired`, `error`. *This deviates from `Screens.md` Screen 11's literal three failures (declined / wrong account / timed out): when **adding** a Drive, "wrong Google account" can't be detected in general — nothing records which Google address a member is supposed to use — so the honest, checkable form of it is `already_linked`. Renewing is the case where it **can** be checked, and `wrong_account` is that check (below).*

### Renewing a lapsed account (implemented)

`POST /api/accounts/:id/renew` (`startAccountRenewal`) is the same consent leg with two differences: the signed `state` carries a `renewAccountId`, and Google is given the account's own address as a `login_hint` so the owner is offered the one Drive that needs renewing rather than an account chooser. The return leg shares everything up to the scope check — a decline is a decline either way — and then branches to `completeAccountRenewal`, which **updates the existing row** instead of inserting one: new refresh/access tokens, capacity re-read (a renewal is the one moment we are certainly talking to that Drive), status back to `active`.

The address comparison is the part that matters. Google's screen will happily let whoever is sitting at the keyboard sign in as somebody else, and writing that grant onto this row would leave the pool pointing a member's Drive at another account's storage, capacity figures and all. So the returned address is compared against the stored one, case-insensitively, *before* anything is written, and a mismatch has its grant revoked at Google rather than stored — reported as `wrong_account`. Renewal is deliberately allowed from any status, not only `revoked`: a grant can stop working before the scheduled `token-check` (§8) has noticed, and an admin needs something to do about it in the meantime.

The state token is what makes this safe to expose as one route. `renewAccountId` is signed along with the admin and owner ids (`backend/src/lib/oauthState.ts`), so it cannot be added to somebody else's state to redirect a fresh grant onto an account of the attacker's choosing, and a present-but-malformed value is rejected rather than ignored — silently dropping it would turn a renewal into an attempt to add a duplicate Drive.

### Google OAuth gotchas (plan around these)
- **Refresh-token expiry in "Testing":** an OAuth consent screen left in *Testing* publishing status expires refresh tokens after **7 days**, which silently breaks the whole pool. Publish the consent screen to **Production** (light process for a personal app), or use an **Internal** app if on Google Workspace.
- **Offline access + consent prompt** are required to reliably receive a refresh token. Both are set (`access_type: 'offline'`, `prompt: 'consent'`); a consent that still yields no refresh token is reported as `no_offline_access` rather than stored half-working.
- **Scopes:** request only the Drive scopes actually needed — in practice `drive.file` and `userinfo.email`. `drive.file` limits the app to files it creates itself, which is all the chunk store ever touches; it is the technical guarantee behind the promise the wizard makes that the owner's own Drive files stay unseen, and it still permits the `about.get` call that pool capacity comes from. Both scopes are non-sensitive, so the consent screen needs no Google app verification. Google's screen lets an owner untick a permission, so the granted scopes are checked on return and a partial grant is treated as `declined`.
- **No storage limit reported:** Drives sharing an organisation's pooled storage return no `storageQuota.limit`, so their capacity can't be computed — reported as `unreadable_quota` instead of recorded as zero.

---

## 6. Security model

The token dimension is fixed (server-side, encrypted, mediated). The variable dimension is *who can read file contents*. We ship **Model 2** by default; Model 3 is an available upgrade (rationale in `DESIGN.md`).

- **Model 1 — server-side keys, no at-rest encryption.** Backend fetches/serves plaintext. Simplest; backend (and admin, and anyone who compromises the box) can read everything. Not our default.
- **Model 2 — envelope encryption at rest (DEFAULT).** Data is encrypted with keys the backend manages *before* it reaches Google Drive. The **master key comes from the environment/secret store, never from a column beside the ciphertext** (golden rule #4). Protects against Google seeing files and against a leaked Drive token. The backend still holds keys, so it can still read — acceptable for a trusted home host.
- **Model 3 — end-to-end / zero-knowledge (optional).** Backend only ever handles ciphertext; the key is derived (argon2) from each user's passphrase and lives only on the client. Admin and a compromised server genuinely cannot read a user's files. Costs: no server-side previews/search, no data recovery if the passphrase is lost, more complex client. Choosing this constrains auth: those users can't use pure social login / magic links for the encrypted data, because there must be a user-only secret to derive the key from.

Rule of thumb encoded in the design: **if the server must be unable to read files, the server must never possess the key or the plaintext.** In Model 3 the API returns ciphertext and the client decrypts.

Encryption primitives: AES-256-GCM (Node `crypto`, OpenSSL-backed — fast, not a bottleneck), applied in-app before each chunk is handed to the Drive client. Password hashing: argon2.

**How Model 2 is actually implemented** (`backend/src/lib/chunkCrypto.ts`, distinct from `backend/src/lib/crypto.ts`, which seals the stored Google tokens):

- Each chunk gets its **own** key, derived with HKDF-SHA256 from the master key, salted with that chunk's id and labelled `pinevault:chunk:v1`. No per-chunk key is written anywhere, so golden rule §2 #6 holds in its strongest form: there is nothing beside the ciphertext to steal, and losing the whole database still leaves every chunk on Drive unreadable. Two chunks never share a key despite sharing one master.
- What lands on Drive is `authTag(16) || ciphertext`. The IV is **not** in the blob — it lives in `chunks.nonce` (§4). A blob is therefore useless alone: reading a chunk back needs the master key *and* the row, which is what makes a leaked Drive token (or Google itself) a non-event.
- Decryption refuses anything it can't prove is intact: GCM's tag catches a modified or truncated blob, and the plaintext checksum catches the case where the right blob was decrypted against the wrong row. Half a file, silently, is worse than an error (`AGENTS.md` §12 "fail safe").
- Chunk size is **8 MiB**, a chosen default rather than a documented one — large enough that a big file isn't thousands of Drive round-trips, small enough that a few in flight still fit the 512 MB the free web tier gives us (§9). It lives in one constant, `CHUNK_SIZE_BYTES`.

Rotating `MASTER_ENCRYPTION_KEY` now makes stored **files** unreadable as well as stored tokens (§9).

---

## 7. Redundancy strategy

- **Phase 1 (now): 2-copy replication.** Each chunk is written to 2 different `google_accounts`. Simple, robust, trivially rebuildable. A "disk" here is a *whole Google account* — sized so we can lose one entire account and still rebuild.
- **Phase 2 (later): Reed-Solomon erasure coding.** More space-efficient (e.g. 4 data + 2 parity). Defer until replication is solid; erasure coding in pure Node/JS is immature, so evaluate a vetted native/WASM library (or a small dedicated Go helper invoked as a one-off process) when we get here — not a daemon, to stay consistent with the no-Docker, no-standing-service constraint (§9).

Always size redundancy so the loss of one entire account (suspension, revoked token, member leaving) is survivable, and **test restore before trusting anything irreplaceable.**

**Re-replication has two triggers, and only one is built.** The mechanism is the same either way — find chunks with fewer than `REPLICA_COUNT` locations, write the missing copies onto accounts that don't already hold them:

- *Departure* (built): an admin removing a Drive from the pool. `backend/src/services/accounts.ts` refuses the removal outright unless `REPLICA_COUNT` other **active** accounts remain with room between them, then queues `evacuateAccountCopies` (`backend/src/services/storage.ts`) to move every copy off before the row is deleted and the grant revoked. Note the account-count half of that rule: the copies of one chunk must sit on that many *different* accounts and the departing one can't be among them, so **removing a Drive from a two-Drive pool can never preserve redundancy** — free space on the survivor is irrelevant. The evacuation is idempotent and re-queues itself per batch, so a free instance being put to sleep mid-way (§9) resumes without over-replicating or double-charging, and it reads through the surviving copy when the departing Drive's own token has already lapsed.
- *Loss* (built): a chunk that has fallen below `REPLICA_COUNT` on its own — a revoked account, a copy deleted at Google. `rebuildUnderReplicatedChunks` (`backend/src/services/storage.ts`) restores the missing copies, triggered by the scheduled `rebuild-scan` job (§8). Both triggers share one primitive, `addChunkCopy`, so "write another copy somewhere that doesn't have one" is implemented once.

---

## 8. API surface (route groups)

- `/api/auth/*` — Better Auth (identity).
- `/api/accounts/*` — link/unlink Google accounts (OAuth callback), account health, capacity. **Admin-only** — these routes are gated to the admin role; no account-linking endpoint is ever exposed to members. Specifically: `GET /` (pool list), `GET /pool-health` (redundancy figures for the admin overview), `GET /:id`, `DELETE /:id` (unlink), `POST /link/start` and `GET /oauth/callback` (the two legs of the consent flow, §5), and `POST /:id/renew` (re-consent for a lapsed Drive, §5 — returns the same `{ authUrl, callbackOrigin }` pair as `POST /link/start`, and its result arrives through the same pop-up bridge).

`GET /pool-health` serves the admin overview's one non-derivable figure (`Screens.md` Screen 9): `{ underReplicatedFiles, unrecoverableFiles }`, counted in **files** rather than chunks because that is the unit an admin thinks in. Everything else on that screen comes from `GET /` and `GET /api/members`; under-replication can't, because it is a property of `chunk_locations` rather than of any account. The two counts overlap by design — a file with a missing piece is also under-replicated — and the screen subtracts one from the other so nobody is told about the same file twice. It must stay registered **above** `GET /:id`: Express matches in order, and below it this path would be read as an account id.

`DELETE /:id` answers two different ways, because removing a Drive is two different operations depending on what it holds (§7 "departure"). A Drive holding nothing is gone by the time it responds → `204`. One holding copies can't be, so its copies are queued for re-replication and it answers `202 { status: 'evacuating', copies, storedBytes }` — **the account stays in `GET /` until the queue finishes**, which is honest rather than tidy: it really is still in the pool, still holding data. It is marked `leaving` for that whole period (§4), so a reloaded page still says so, and calling `DELETE` again on a `leaving` account is safe — it re-measures and carries on, which is the only way back if an evacuation gave up. A pool that couldn't rebuild those copies gets a `409` naming which of the two conditions failed. The `storedBytes` on the account DTO exists for this flow (see §4's note on `used_bytes`) — the figure Screen 12 quotes as needing to be rebuilt.
- `/api/nodes/*` — browse tree, get/rename/move/delete nodes. Every route authorizes the node against the session. Listing and creating take a `spaceId` (§4 `spaces`); a move names its destination space explicitly, and omitting it means "stay where you are". `GET /?spaceId=…&foldersOnly=true` returns every folder in one space in a single query — the move dialog's picker needs the whole tree, and one round trip beats one per level on a free-tier database (§10).
- `/api/spaces/*` — the logged-in member's own spaces (`DESIGN.md` §3, §4.5): `GET /` (list, with per-space `usedBytes` and `itemCount`), `POST /`, `PATCH /:id`, `DELETE /:id`. Member-facing by definition and scoped to the session — there is no admin view of anyone's spaces, because the admin sets the total allowance and not how it's divided (`DESIGN.md` §4.4). `GET /` also guarantees the member has a starter space, so browsing can never land on "no spaces".
- `/api/upload` — the resumable (tus) upload endpoint, served by `@tus/server`. Mounted **before** `express.json()` for the same reason Better Auth is: a `PATCH` carries raw file bytes and a body parser in front of it would consume the stream. Three hooks carry our concerns (`backend/src/routes/upload.ts`): `onIncomingRequest` authorizes every verb including the byte-carrying `PATCH` (an upload URL is a reference like any other — golden rule §2 #4 — and a `DELETE` also releases the reservation); `onUploadCreate` runs both quota checks and writes the `pending` node plus the `queued` job row before a single byte is accepted; `onUploadFinish` hands the received file to the queue and returns `{ nodeId, jobId }`. It owns its own CORS headers, since the tus protocol needs a header set the app-wide middleware doesn't allow — so that middleware skips this path rather than emitting duplicates.
- `/api/download/:nodeId` — authorized streaming download. Chunks are pulled, decrypted and written one at a time with backpressure, so a large file never has to fit in memory. This runs on the API rather than the queue exactly as §3 step 4 specifies — a background job has no HTTP response to stream into. Once bytes are on the wire a mid-stream failure destroys the connection rather than appending a JSON error to a half-written file: the declared `Content-Length` won't match, so the client sees a truncated download instead of a corrupt one that looks complete.
- `/api/members/*` — admin: create/manage members, set quotas. `GET /` (roster with derived `usedBytes` and last-active), `POST /` (returns the one-time temp password), `PATCH /:id/quota`, `POST /:id/reset-password`, `DELETE /:id`, `GET /:id/activity`.

`DELETE /:id` removes the member **and everything they own** — see §3 "Removing a member" for the ordering and the two refusals (`409` for the last admin, `409` naming a Drive of theirs that is still pooled). `204` on success; the Drive cleanup is on the queue by then, so the response does not wait for Google. The confirmation in front of it (`frontend/src/components/RemoveMemberDialog.tsx`) follows Screen 12's pattern rather than Screen 13/14's plain "remove": it states what is about to be destroyed, blocks outright on the pooled-Drive case, and requires the admin to type the member's name. That is an addition beyond the literal spec, made because the two actions are equally irreversible — and it deliberately quotes **bytes but never a file count**, because Screen 14 forbids the admin's interface from revealing what a member has stored, "not a count" included. The account DTO in `GET /api/accounts` carries `ownerUserId` so that dialog can tell whether a Drive is theirs before anything is typed.
- `/api/jobs/*` — job status/progress for the UI.
- `/api/cron/housekeeping` — `POST`, the one endpoint no user is behind. The external pinger (§9) calls it every few minutes with `Authorization: Bearer $CRON_SECRET`; it verifies the secret in constant time (`backend/src/lib/cronAuth.ts`), enqueues the three maintenance jobs, and answers `202 { queued }`. It does no work inline, so a pinger with a short timeout can't half-run anything, and a server with `CRON_SECRET` unset answers `503` rather than running unauthenticated. The three jobs are `rebuild-scan`, `token-check` and `reservation-sweep` (`backend/src/jobs/housekeeping.ts`) — one queue with a task discriminator rather than three queues, because each task still gets its own retries and backoff while the runner only needs one more poller, and pollers compete for the two-connection pool a free tier allows.
- `/api/me` — the logged-in user's own profile (id, displayName, email, role, quotaBytes, usedBytes, mustChangePassword), plus `POST /me/password` for Screen 3. The one route group that stays reachable while `must_change_password` is set (§5), since it is both how the app discovers the gate and how it is lifted. `POST /me/password` is scoped to the session by construction — no user id crosses the wire, so it cannot be pointed at anyone else. Added when the frontend was wired to these routes: no other route returns this for a non-admin member — `/api/members` carries the same fields but is admin-only (§8 above, `AGENTS.md` §2 #11), and Better Auth's `/api/auth/get-session` only carries identity fields, not the app-domain ones this table's closing note assigns to `users`. Thin — `requireSession` (`backend/src/auth/middleware.ts`) already resolves everything but `usedBytes` onto `req.authUser`.

Handlers are thin; logic is in `services/`.

**Errors.** Every failure leaves through one Express error handler (`backend/src/lib/errors.ts`) as `{ error: { code, message, …safeDetails } }`. A typed `AppError` carries its own status, a stable `code` the frontend can branch on, and a message written to be shown to a person (`DESIGN.md` §6.5) — `QUOTA_EXCEEDED` is the one that also carries numbers, because the upload tray states the arithmetic. Anything else is a `500 INTERNAL_ERROR` with a generic message, and it is the only case that gets logged.

One translation sits between those two: a **`ZodError` becomes a `400 BAD_REQUEST`**. Every route validates params, query and body at the boundary with `.parse()` (`AGENTS.md` §7), and Zod's error is not an `AppError` — so until this was added a client sending a malformed id got a `500` and put a stack trace in the log for a mistake that was never the server's. Nothing leaked either way, but the status was wrong and production logs would have read as if the server were failing. The response carries a **fixed** sentence and never Zod's `issues`: those name field paths and schema constraints, which are internals, and they echo the rejected value straight back. Like every other 4xx here it is not logged at all — a refusal is an ordinary answer, and logging routine ones is how a log stops being read.

**Implementation status.** Identity auth, the admin seed (§5), the data-flow schema/migrations, the metadata read/write routes above, the **admin-only OAuth account-linking flow** (§5), **member spaces** (§4 `spaces`, `DESIGN.md` §4.5), the **full storage path** — resumable upload, the in-process job runner, chunking, per-chunk encryption, 2-copy replication across pooled Drives, chunk cleanup on delete, and streaming download — **safe removal of an account from the pool** (§7 "departure": preflight, queued evacuation, grant revoked on the way out), **scheduled housekeeping** (the rebuild scan, token-expiry check and abandoned-reservation sweep described below), **re-consent for a lapsed account** (§5 "Renewing a lapsed account"), the **forced first-login password change** (§5, `Screens.md` Screen 3), and **removing a member with everything they own** (§3, `DELETE /api/members/:id`) are implemented against these tables.

Deliberately not yet implemented (out of scope until specified):

- **Erasure coding** — §7 phase 2, unchanged. Replication is what ships.

**Scheduled housekeeping (built).** The three jobs `/api/cron/housekeeping` queues, all idempotent and all safe to run on every ping:

- **`rebuild-scan`** — re-replicates chunks that have fallen below `REPLICA_COUNT` (§7 "loss"). Reports rather than throws for the two conditions it cannot fix: a pool with no room, and a chunk with no copy left anywhere. Failing the job on either would retry a permanent condition on a backoff while starving the chunks in the same pass that *could* be repaired. A chunk that has lost every copy is unrecoverable by definition and is logged as such — the scan sees it at all because it counts locations through a `left join`, which an inner join would silently have hidden.
- **`token-check`** — asks Google whether each stored grant still works, so a lapsed one surfaces on the Accounts page instead of inside a member's failed upload; §5's 7-day refresh-token expiry under *Testing* publishing status makes that a question of when, not if. It moves in both directions (`revoked` → `active` once renewed) and treats an inconclusive answer as no answer: `checkGrant` (`backend/src/drive/client.ts`) returns `ok` / `revoked` / `unreachable` instead of throwing, precisely so a Google outage cannot flip the whole pool to "permission expired". Only a positive rejection (400/401) ever marks an account. `error` accounts are left alone — that status is not about the grant.
- **`reservation-sweep`** — releases `pending` nodes whose transfer never finished. A reservation used to come back only when the client actively cancelled (tus `DELETE`) or the job failed, so a browser that simply disappeared mid-transfer left one counting against the member's allowance indefinitely. Swept nodes are marked `error`, not deleted: `error` is excluded from the used-bytes sum so the allowance returns either way, and the surviving row is what lets the member find out (`Screens.md` Screen 6, Screen 8) in a product with no email. The window is 24 hours (`UPLOAD_EXPIRY_MS`, `backend/src/lib/uploadStore.ts`) — a chosen default weighing "resumable uploads exist to survive a bad connection, so don't punish someone finishing tomorrow" against "an abandoned upload shouldn't hold a quota for a week". The scratch file goes at the same time, since those bytes are plaintext (§9). *Deviation from what this section previously predicted:* the disk half calls the datastore's own `deleteExpired()` rather than `@tus/server`'s `cleanUpExpiredUploads()` — the same call one layer down, so a job processor needn't import a route module. It removes only genuinely incomplete transfers (`size !== offset`), so a finished upload waiting on the queue is never touched.

**Operational note.** The pool needs **at least two linked Google accounts with free space** before any upload can succeed, because §7 phase 1 requires each chunk on two different accounts and the allocator refuses to write only one copy. With a single linked Drive, uploads fail with a plain-language message naming that cause. This is the documented redundancy guarantee, not a bug; relaxing it is a one-constant change (`REPLICA_COUNT`, `backend/src/services/storage.ts`) that would need §7 rewritten first.

---

## 9. Deployment topology

**No Docker, no self-hosted host, no standing infrastructure to patch.** Everything runs on free-tier managed services. This is a deliberate change from the original single-host Docker Compose design — the rationale and the constraints it imposes are recorded here so nobody re-introduces Docker or a Redis/rclone daemon without re-reading this section.

**Database — [Neon](https://neon.tech) (free tier).** Serverless Postgres: generous free tier (enough for this app's ~2–6 users and metadata-only rows — file bytes live in Drive, not Postgres), autosuspend when idle, a plain `postgres://` connection string that Drizzle (and pg-boss) use exactly as if it were any other Postgres. No server for us to provision, back up, or patch. Chosen over Supabase (extra features we don't need, since Better Auth already covers identity) and over Render's own free Postgres (Render deletes free databases after 30 days — not viable for a database that must persist). Use Neon's pooled connection string for the app at runtime; use the direct (unpooled) one for `drizzle-kit` migrations if the pooler ever rejects a migration-only operation.

**Compute — one Node.js web service (free tier, e.g. [Render](https://render.com)).** The `backend/` app (API + in-process job runner, §2) deploys as a single native Node service — no Dockerfile: the host's own Node buildpack runs `pnpm install && pnpm build`, then `pnpm start`. This is the direct consequence of there being no free tier for a second, always-running "background worker" service (those require a paid plan on Render and equivalents) — so the job runner cannot be a separate deployable and must live inside the one process that free hosting gives us for free.

*What those two scripts do:* `pnpm build` type-checks and emits nothing (`noEmit`, `backend/tsconfig.json`), and `pnpm start` runs `src/index.ts` through **tsx** — the same loader `pnpm dev` uses, minus the watcher. There is no `dist/`. A compiled build was tried and doesn't work: `tsc` does not rewrite the `@/*` path aliases the whole backend imports by, and `"moduleResolution": "bundler"` emits extensionless relative specifiers that Node's ESM loader refuses, so the emitted output could not start at all. Running the sources directly avoids both without adding a dependency (`tsx` was already installed) or rewriting every import in `backend/src/`. `build` is still worth running on deploy: it is the gate that fails a push carrying a type error. The cost is a little startup transpilation, which is noise next to this tier's cold starts.
- Free web services on this tier idle-sleep after ~15 minutes without traffic and cold-start (tens of seconds) on the next request. Acceptable for a personal/family app (`AGENTS.md` §1 scale), and consistent with the non-goals in §10 (not sub-second latency).
- An in-flight request (an upload, a browse) keeps the process awake long enough to enqueue and usually drain its own jobs. For jobs that must run even with no user active (scheduled integrity/rebuild checks, token-expiry warnings), an external free cron pinger (e.g. cron-job.org, or a scheduled GitHub Actions workflow) calls a lightweight authenticated endpoint every few minutes: `POST /api/cron/housekeeping` with `Authorization: Bearer $CRON_SECRET` (§8, `.env.example`). That call both wakes a sleeping instance and triggers the due housekeeping jobs — there is no separate cron/worker product involved. Nothing breaks if the pinger is never set up; the maintenance simply never runs, which is what makes it safe to defer until deployment.
- `@tus/file-store`'s in-progress upload chunks live on the service's local disk (`TUS_UPLOAD_DIR`, `.env.example`), which is ephemeral on this tier (wiped on redeploy/restart). This is fine as long as the job runner moves completed uploads into Drive promptly rather than leaving them queued for a long time — don't defer that processing. It is also, briefly, the one place a member's file exists as plaintext, which is unavoidable in Model 2 (§6) and the reason the processor deletes it as soon as the chunks are committed, success or failure. `SIGTERM`/`SIGINT` drain the queue before exit so an in-flight job isn't cut off between writing chunks to Drive and recording them.
- If cold starts or ephemeral disk ever become unacceptable, the fallback is a genuinely always-on free VM (e.g. Oracle Cloud's Always Free Ampere tier) running the same plain `pnpm build && pnpm start` — still no Docker required, just a longer-lived process. Note in practice that tier has known signup/regional-capacity friction, which is why it's a fallback and not the primary recommendation.

**Frontend — static hosting (free tier, e.g. Render Static Site, or Vercel/Cloudflare Pages).** `frontend/` builds to static files (`pnpm build`) and is served from a CDN with HTTPS included — no `nginx`, no reverse proxy we run ourselves. The SPA calls the backend's public URL directly (`VITE_API_BASE_URL`, `.env.example`); CORS is handled in the Express app rather than a proxy layer. If the chosen static host and the Node service are the same provider (e.g. both on Render), routing can stay same-origin instead; either way there is no container image and no shared build step between the two — they remain fully independent projects (`AGENTS.md` §4).

**Secrets.** The master encryption key, OAuth client secret, Better Auth secret, `DATABASE_URL`, `CRON_SECRET`, and the seeded admin's credentials (`ADMIN_PASSWORD`, §5) are set as environment variables in the hosting provider's dashboard (and in a local `.env` for dev) — never in code, never in an image, because there is no image. Rotating `MASTER_ENCRYPTION_KEY` makes every stored Google token unreadable *and* every stored file undecryptable (§6): it would mean re-linking every pooled account and losing every file already in it. Back it up before you need it.

**Google OAuth redirect URI.** `GOOGLE_OAUTH_REDIRECT_URI` must match a URI registered on the Google OAuth client exactly, so each environment (local dev, production) needs its own entry there pointing at that environment's backend origin. The backend derives the origin it hands the frontend for verifying the pop-up's result from this same value, so there is one place to get it wrong rather than two.

**Local development** mirrors production: no `docker compose up`, no containers of any kind. `pnpm dev` in `frontend/` and `pnpm dev` in `backend/`, each against its own `.env`. Point `DATABASE_URL` at a free Neon branch (a separate dev branch off the same free project is enough — Neon branching is free-tier) or any local Postgres install if you prefer to work offline; there is no Redis and no rclone binary to install either way.

### Deployment run-through

The order below is the dependency order — each step needs something from the one before it. Written 2026-07-27; the parts that could be checked without real accounts were checked, and are marked.

**1. Generate the secrets first, and back one of them up before anything else.** Three fresh values, none of them reused from dev:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"   # MASTER_ENCRYPTION_KEY
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))" # BETTER_AUTH_SECRET
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))" # CRON_SECRET
```

**`MASTER_ENCRYPTION_KEY` must be backed up somewhere you control before a single file is uploaded.** Rotating or losing it makes every stored Google token unreadable *and* every stored file undecryptable (§6) — the pooled accounts would need re-linking and the files would be gone, because the per-chunk keys are derived from this one and never stored. This is the one value in the system with no recovery path. A password manager entry is enough; the hosting dashboard alone is not, because that is the thing you would be recovering from.

**2. Neon — a production branch.** Create a branch off the same free project (branching is free-tier) so dev and production never share rows. Take the **pooled** connection string for `DATABASE_URL` at runtime; keep the direct/unpooled one to hand, because `drizzle-kit` occasionally needs it for a migration the pooler rejects.

**3. Google Cloud — the OAuth client.** In one project, under APIs & Services:

- Enable the **Google Drive API**.
- OAuth consent screen: **External** (Internal on Workspace), scopes `drive.file` and `userinfo.email` — both non-sensitive, so no app verification is needed.
- **Publish the consent screen to Production.** A screen left in *Testing* expires every refresh token after 7 days, which silently breaks the whole pool (§5). This is the single most consequential setting on this list and nothing in the app can detect or compensate for it.
- Credentials → OAuth client ID → **Web application**. Register the redirect URI **verbatim**: `https://<backend-origin>/api/accounts/oauth/callback`. The backend derives the origin it hands the frontend for verifying the pop-up's result from this same value, so a mismatch breaks the return leg rather than just the redirect.

**4. The backend web service.** Root directory `backend/`, native Node (no Dockerfile), build `pnpm install && pnpm build`, start `pnpm start`. Every variable below goes in the provider's dashboard. `.env.example` is the complete list of what the code reads, and the two were checked against each other in both directions (see "verified" below); the only two it declares that do **not** belong here are `TEST_DATABASE_URL` (tests only) and `NODE_ENV`'s dev value:

| Variable | Production value |
|---|---|
| `NODE_ENV` | `production` |
| `API_PORT` | usually **leave unset** — see the port note below |
| `APP_URL` | `https://<backend-origin>` |
| `BETTER_AUTH_URL` | `https://<backend-origin>` (same value) |
| `FRONTEND_ORIGIN` | `https://<frontend-origin>`, exact, **no trailing slash** — this is the only origin CORS and Better Auth's `trustedOrigins` will accept |
| `DATABASE_URL` | Neon pooled string for the production branch |
| `BETTER_AUTH_SECRET` | from step 1 |
| `MASTER_ENCRYPTION_KEY` | from step 1, already backed up |
| `CRON_SECRET` | from step 1 |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | from step 3 |
| `GOOGLE_OAUTH_REDIRECT_URI` | `https://<backend-origin>/api/accounts/oauth/callback`, byte-identical to what step 3 registered |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | the first admin, for step 5 |
| `ADMIN_QUOTA_BYTES` | optional; the admin's own allowance in bytes |
| `TUS_UPLOAD_DIR` | leave unset (defaults to `.tus-uploads`) |

*The port note.* `config.ts` resolves the listen port as **`API_PORT` → `PORT` → 3000** (decided 2026-07-27). Ours wins, so a local `.env` always decides in development; `PORT` is the near-universal convention among hosts that assign a port per deploy, so on those you set nothing and it works. Only set `API_PORT` in production if your host wants a specific fixed port. This ordering exists because a service bound to the wrong port fails its health check with no other symptom, which is a miserable thing to debug from a deployment log.

*`FRONTEND_ORIGIN` and `VITE_API_BASE_URL` reference each other across the two services*, so create both (to learn their origins) before setting either, then redeploy whichever you set second.

**5. Migrate and seed, against the production database.** From `backend/`, with `DATABASE_URL` pointing at the production branch:

```bash
pnpm db:migrate    # applies the five migrations in src/db/migrations/
pnpm db:seed       # creates the admin from ADMIN_*, idempotent
```

The seeded admin is **not** put through the forced password change (§5) — `must_change_password` defaults to false and the seed doesn't set it, which is right, because that admin chose their own password in the environment. Only members an admin creates are gated.

**6. The frontend static site.** Root `frontend/`, build `pnpm install && pnpm build`, publish `dist/`. Set `VITE_API_BASE_URL` to `https://<backend-origin>/api` at build time — it is baked into the bundle, not read at runtime, so changing it needs a rebuild. If both services sit on one provider and share an origin, `/api` is enough.

*Three things the PWA (§2) needs from the host, none of them configuration we own.* It must be served over **HTTPS** — browsers refuse to register a service worker otherwise (localhost excepted), which every free static host gives you anyway. `sw.js`, `registerSW.js` and `manifest.webmanifest` must be served **from the site root**, which is where `pnpm build` puts them; a host that rewrites paths or serves the SPA fallback for unknown files would break the registration. And `sw.js` itself must not be cached aggressively — browsers already treat it specially, but a CDN rule with a long `max-age` on it will pin members to an old build. The hashed files under `assets/` are the opposite: they are safe to cache forever.

**7. The cron pinger.** Point a free scheduler (cron-job.org, a scheduled GitHub Actions workflow) at, every few minutes:

```
POST https://<backend-origin>/api/cron/housekeeping
Authorization: Bearer <CRON_SECRET>
```

That call both wakes a sleeping instance and queues the three maintenance jobs (§8). Nothing breaks if it is never set up — the maintenance simply never runs.

**8. Link two Drives before expecting an upload to work.** The pool needs **at least two linked Google accounts with free space** or the allocator refuses every upload with a plain-language message (§8 "Operational note"). This is the documented redundancy guarantee, not a misconfiguration.

**9. Then test restore, before trusting anything irreplaceable** (§7). Upload a file; confirm in `chunk_locations` that each chunk has copies on **two different** `google_accounts`; delete one account's copy directly out from under it (remove the Drive file, or the `chunk_locations` row); trigger `POST /api/cron/housekeeping` and confirm the `rebuild-scan` puts the copy back; then download the file and confirm it arrives byte-identical. A download that can't prove integrity fails rather than returning damaged bytes (§6), so a successful download *is* the verification.

#### What was verified locally, 2026-07-27

Run from a clean checkout against the dev Neon branch, with no server left running afterwards (`AGENTS.md` §2 #2):

- **`pnpm build` then `NODE_ENV=production pnpm start`** boots both the API and the in-process job runner from the sources through tsx — the exact pair of scripts step 4 configures.
- **Every route group is closed by default.** `GET /api/me`, `/api/nodes`, `/api/members` and `/api/accounts` each answer `401` with no session.
- **The cron endpoint's gate holds and the jobs really drain.** A missing credential, a wrong secret and a `Basic` scheme instead of `Bearer` all get `401`; the correct secret gets `202 {"queued":["rebuild-scan","token-check","reservation-sweep"]}`, and all three jobs were then observed reaching `completed` in pg-boss rather than merely being accepted.
- **`.env.example` and the code agree** — 19 declared variables, nothing declared that isn't read, and the only variable read that isn't declared is **`PORT`**, deliberately: it is injected by the host, never written into a `.env` file, and `API_PORT` wins over it anyway, so a line for it in the template would be dead configuration. It is documented in the `API_PORT` comment instead. Worth re-running whenever a variable is added, since the failure mode is a dashboard field nobody knows to fill in — and worth knowing about that one asymmetry first, so a re-run reads as 19-vs-18 by design rather than as a regression.
- **Migrations are consistent and applied** — five files, journal intact (`drizzle-kit check`), five rows in `drizzle.__drizzle_migrations`, twelve tables in `public`. (Re-checked 2026-07-27 after migration `0004`, which adds a value to an existing enum and so changes no table count.)
- **`VITE_API_BASE_URL` really is baked into the static build** — verified by building with a sentinel origin, finding it in `dist/assets/`, and rebuilding with the defaults.

#### The restore test — run for real, 2026-07-27

Step 9 above, run end to end against the **real** pooled Google Drives with the user's explicit go-ahead, using a 64 KiB file the test generated itself (nothing pre-existing was touched):

1. Signed in as the seeded admin and uploaded through the real tus endpoint. *(Better Auth rejects a request with no `Origin` — `MISSING_OR_NULL_ORIGIN` — which a browser always sends and `fetch` does not. Worth knowing before scripting against `/api/auth`.)*
2. The job runner encrypted, chunked and placed it: **1 chunk, 2 copies, on 2 different Drives.**
3. **Destroyed one copy for real** — deleted the Drive file at Google *and* its `chunk_locations` row. Confirmed exactly one copy surviving. (Deleting only the Drive file would not have exercised anything: the rebuild scan counts `chunk_locations` rows, so a chunk whose bytes are gone but whose row remains still looks healthy. Nothing in the system verifies that a Drive file still exists — worth knowing, and arguably worth a job one day.)
4. `POST /api/cron/housekeeping` → `202 {"queued":["rebuild-scan","token-check","reservation-sweep"]}`, and the rebuild scan **restored a second copy onto the other Drive as a new Drive file** — asserted, so a copy that merely reused the deleted file id would have failed.
5. **Downloaded it and compared: byte-identical**, 65536 bytes, `Cache-Control: private, no-store`. Decryption and integrity verification therefore both worked against bytes that had made a real round trip through Google.
6. Deleted the test file and confirmed every copy was removed from both Drives, leaving the pool exactly as it started — 2 Drives, both `active`, every pre-existing chunk still at 2 copies.

Server killed afterwards and port 3000 confirmed free.

**One thing this surfaced, unresolved and worth knowing.** One Drive's `used_bytes` ended ~2 KB higher than the test alone accounts for. Every accounting path in the app was then checked and they are symmetric — `commitChunks` and `addChunkCopy` charge the **ciphertext** length, `releaseStoredLocations` credits the same figure at both of its call sites via `sealedSizeOf`, and `rollbackPlacements` credits nothing because it never charged. The likely cause is instead that **pg-boss shares this database**, so jobs enqueued by earlier *test* runs sat in `created` state until a real job runner was started for this test and drained them: four `upload` jobs completed in the window against the one this test created. Remember also that `used_bytes` is not a pure ledger of PineVault's own bytes — it *starts* from the Drive's own pre-existing usage read at link time (§5), so it was always an estimate. This is a reason to run tests against a separate branch (see "Running the tests"), not just a tidiness argument.

### Running the tests

The backend suite is a set of **integration** tests against a real Neon branch, not a mocked database (Google is always mocked; nothing in the suite needs real Google credentials). Most tests are scoped to a fixture user and disturb nothing, but three files — `services/storage.test.ts`, `services/accounts.test.ts` and `services/housekeeping.test.ts` — assert on state that is genuinely **pool-wide**, because the code under test is: the chunk allocator chooses from every active `google_accounts` row, the removal preflight counts them, and the rebuild scan walks every chunk.

So those tests need a branch whose pool is **empty**. Once a real Drive is linked, "an empty pool refuses to place a chunk" silently becomes an assertion about the household's actual storage. This is not hypothetical — it happened on 2026-07-27, when two real Drives were linked to the dev branch and twelve assertions across those three files began failing with chunk placements onto accounts no test had created.

**Set up a second branch, once:**

1. Create a branch in Neon (a branch, not a project — it costs nothing extra on the free tier).
2. Run the migrations against it: in `backend/`, with `DATABASE_URL` temporarily pointed at the new branch, `pnpm db:migrate`. `drizzle-kit` reads `DATABASE_URL` and knows nothing about `TEST_DATABASE_URL`.
3. Put the branch's connection string in `backend/.env` as `TEST_DATABASE_URL`, and restore `DATABASE_URL`.

`TEST_DATABASE_URL` is consulted **only** when `NODE_ENV` is `test`, which vitest sets and `process.loadEnvFile()` will not overwrite (it never overrides an already-set variable). So it can sit in a `.env` permanently without any risk of repointing `pnpm dev` or a deployed server at the test branch.

There is a second reason beyond pool isolation: **pg-boss lives in the same database** (§2). A test that enqueues a job leaves it in `created` state, and the next real job runner started against that database will happily drain it — against the real pool. Keeping the tests on their own branch keeps their queue on that branch too.

Do **not** seed the test branch, and do not link Drives to it. The fixtures create everything they need. If the pool is not empty the three files above fail immediately with the remedy rather than producing a dozen misleading assertion failures — `assertPoolIsolated` in `src/lib/testFixtures.ts`, which deliberately refuses rather than deleting: its companion `reapStrayTestFixtures` only ever removes rows carrying the synthetic `test-` prefix, precisely so it can never delete a household's real linked Drive.

#### What is still open, and why

Everything left needs credentials or accounts that don't exist yet, and faking them would produce a checklist that looks verified and isn't (`AGENTS.md` §10, §11):

- The Neon production branch, the hosted backend service, the Google Cloud project and OAuth client, and the cron pinger — steps 2, 3, 4, 6 and 7 above.
- **The restore test (step 9) has not been run** — though as of later on 2026-07-27 it *can* be. It needs at least two linked Drives, and the dev pool now holds **two** real ones (15 GiB each, both `active`), with every stored chunk at exactly 2 copies — replication demonstrably working against real Google rather than a mock. What is missing is only the decision to run it: the test deliberately destroys a copy on a real Drive, so it is the user's call, not an agent's. The mechanism it would exercise is covered by tests against a mocked Drive client — allocation onto two different accounts, the refusal when fewer have room, `rebuild-scan` restoring a chunk that is down to one copy, and the integrity check that makes a damaged download fail — but **a test with a mocked Google is not a restore test**, and this section should not be read as if it were.
- `MASTER_ENCRYPTION_KEY` being backed up somewhere the user controls (step 1) is by definition not something an agent can do or confirm.

---

## 10. External constraints & non-goals

**Constraints:**
- Google Drive API per-project quotas → all Google-bound calls need backoff+retry, implemented in our own Drive client wrapper (§2) since there's no rclone layer to own it.
- Google ToS: pooling to circumvent quotas is a grey area; this is strictly personal/family use with the members' own (ideally paid Google One) accounts. Not for resale or scale.
- Performance: cloud round-trips mean this is bulk/archival storage, not a working drive. Large-file streaming is fine; lots of small random reads will be slow.
- Free-tier hosting (§9): the backend can cold-start after idling, and Neon's free-tier storage cap and autosuspend add latency on the first query after a quiet period. Both are acceptable at this app's scale but should inform any performance expectations set with users.

**Non-goals:** multi-tenant SaaS, public sharing/collaboration features, mobile-native apps (PWA only), horizontal scaling, sub-second latency.