# BUILD_PLAN.md

> The remaining work on PineVault, in build order. A working queue — **not** a source of truth.
> `AGENTS.md`, `ARCHITECTURE.md` and `DESIGN.md` remain the source of truth (`AGENTS.md` §2 #1);
> every task below names the sections that govern it. If this file and those disagree, they win.
>
> **How to work this file:** take the first task whose box is unchecked, do only that task, run the
> Definition of Done (`AGENTS.md` §9), then tick the box and add a one-line result under it. One
> task per pass. Do not start the next one in the same pass.
>
> **One exception:** a task marked **BLOCKED ON THE USER** is skipped rather than attempted — take the
> next unchecked one after it. **Task 10 is in that state** as of 2026-07-27: its checklist is written, but
> the restore test needs real linked Drives and real hosting credentials. Its box stays unchecked so it
> isn't forgotten. (Task 9 was in that state too and is now done — the user upgraded to Node 24.18.0.)
>
> Audited 2026-07-27 against: backend `typecheck`/`lint` clean, 53 tests passing in 6 files;
> frontend `typecheck`/`lint` clean. Screens 2, 4–16 built. Deferred and deliberately not queued:
> erasure coding (`ARCHITECTURE.md` §7 phase 2). **Progress: every task is done except 10, whose checklist
> is written but whose restore test now needs only the user's go-ahead, not credentials.** The backend
> suite is 185 tests across 17 files — **143 passing, 42 gated behind a test-database branch the user needs
> to create** (see the follow-up section at the end) — and the frontend's is 94 across 8. What remains is
> the user's: the deployment steps in `ARCHITECTURE.md` §9, the browser-level PWA checks under task 11, the
> Neon test branch, and the go-ahead to run the restore test against their real Drives. The four judgment
> calls that were carried as flagged are answered — see "Answered open questions" at the end of this file.

---

## 1 — Make the backend build runnable

- [x] **Fix `pnpm build` → `pnpm start`** — done 2026-07-27. `start` is now `tsx src/index.ts`, `tsx`
      moved to `dependencies`, `noEmit: true` in `backend/tsconfig.json` (with `outDir`/`rootDir`
      dropped as dead config), stale `backend/dist/` removed. Verified: `pnpm build`, `typecheck`,
      `lint` clean, 53 tests pass, and `NODE_ENV=production pnpm start` boots both the API and the
      job runner and answers `401` on `/api/me` and `/api/nodes` unauthenticated. Server killed and
      port 3000 confirmed free. `ARCHITECTURE.md` §9 and `AGENTS.md` §6 updated in the same change.

`backend/tsconfig.json` sets `paths: { "@/*": ["./src/*"] }` and `build` is a bare `tsc`. `tsc`
never rewrites path aliases, and `moduleResolution: "bundler"` emits extensionless relative
specifiers that Node's ESM resolver also rejects. So the emitted `dist/` cannot start: only
`pnpm dev` (tsx) runs today. Nothing else in this file can be deployed until this is fixed.

**Decided approach (2026-07-27):** run tsx in production. `start` becomes `tsx src/index.ts`;
`build` stops emitting and becomes the typecheck gate. `tsx` is already a `backend/` dependency, so
no new dependency is introduced (`AGENTS.md` §10) and no alias rewriting is needed. Move `tsx` from
`devDependencies` to `dependencies` — a production start must not rely on a dev-only install.

Governed by: `AGENTS.md` §5, §6 · `ARCHITECTURE.md` §9 ("the host's own Node buildpack runs
`pnpm install && pnpm build`, then `pnpm start`").

Also: update `ARCHITECTURE.md` §9 to say what `build` and `start` now actually do, in the same
change (`AGENTS.md` §8).

Done when: `pnpm build` passes, `pnpm start` boots the API and the job runner from a clean checkout,
and the process is killed before yielding (`AGENTS.md` §2 #2).

---

## 2 — Safe removal of a Drive from the pool

- [x] **Evacuate copies, check room server-side, revoke the grant** — done 2026-07-27.
      `preflightRemoval` + `beginAccountRemoval` + `finalizeAccountRemoval` (`services/accounts.ts`),
      `measureAccountLoad` + `evacuateAccountCopies` (`services/storage.ts`), a re-queueing
      `QUEUE_ACCOUNT_EVACUATION` processor (`jobs/accountEvacuation.ts`), and `revokeAccountGrant`
      (`services/accountLinks.ts`, so tokens stay opened in one module). `DELETE /:id` now answers
      `204` when the Drive held nothing and `202 {status:'evacuating'}` when its copies must move
      first. 13 new tests in `services/accounts.test.ts` (Drive client and queue mocked, database
      real); suite is 66 passing across 7 files. `ARCHITECTURE.md` §4, §7, §8 updated.

      **Two findings worth recording.** (1) `google_accounts.used_bytes` starts at the owner's *own*
      Drive usage from `about.get`, so the dialog's `otherFreeBytes >= account.usedBytes` was
      measuring the wrong thing — the DTO now carries `storedBytes`, derived from `chunk_locations`,
      and both sides compare against that. (2) Redundancy needs `REPLICA_COUNT` *different* Drives
      and the departing one can't be among them, so **removing a Drive from a two-Drive pool can
      never preserve redundancy** regardless of free space. Both sides now refuse it and say why.

      *Noted, deliberately not fixed (out of scope):* `releaseStoredLocations` credits `used_bytes`
      back by `chunks.size_bytes` (plaintext) while `commitChunks` charges the ciphertext length, so
      the pool's books drift up by 16 bytes per deleted copy. Harmless at this scale but real; the
      new evacuation path uses the correct figure via `sealedSizeOf`. Fold into task 8.

`removeAccount` (`backend/src/services/accounts.ts:47`) deletes the `google_accounts` row and
nothing else. Three problems:

1. `chunk_locations.google_account_id` is `ON DELETE RESTRICT` (`backend/src/db/schema.ts:247`), so
   removing a Drive that holds any chunk copy raises a foreign-key error that surfaces as a 500 —
   not the plain-language refusal `DESIGN.md` §5 ("safe by default") requires.
2. Screen 12's substance — how many files keep a copy there, whether the rest of the pool has room
   to rebuild them, and blocking outright when it doesn't — lives only in the frontend dialog
   (`frontend/src/components/RemoveAccountDialog.tsx` computes `hasRoom` client-side). A client-side
   check is not an enforcement point (`AGENTS.md` §2 #4 posture).
3. `revokeGrant` (`backend/src/drive/client.ts:116`) is called only from `accountLinks.ts`. Removing
   an account leaves its refresh token valid at Google.

Build: a room check in the service that mirrors the dialog's arithmetic and refuses with a typed
error when the remaining active accounts can't hold the evacuated copies; a queue job that
re-replicates every chunk with a copy on the outgoing account onto other accounts before the row
goes (talking to Google belongs on the queue — `AGENTS.md` §2 #7); then delete the row, credit the
pool's books, and revoke the grant. Tokens must not linger in the database after removal.

Governed by: `Screens.md` Screen 12 · `ARCHITECTURE.md` §4 (`chunk_locations`), §7, §8 ·
`DESIGN.md` §4.4, §5.

Done when: removing an account that holds copies rebuilds them elsewhere first and succeeds;
removing one when the pool has no room refuses with a plain-language reason and changes nothing;
tests cover both branches plus the credit-back arithmetic.

---

## 3 — Scheduled housekeeping

- [x] **The cron-triggered endpoint and the jobs behind it** — done 2026-07-27.
      `POST /api/cron/housekeeping` (`routes/cron.ts`) verifies `CRON_SECRET` in constant time
      (`lib/cronAuth.ts`), enqueues three jobs and answers `202 {queued}`; unset secret → `503`, never
      open. One `QUEUE_HOUSEKEEPING` queue with a task discriminator (`jobs/housekeeping.ts`) rather
      than three queues — same per-job retries, one fewer poller competing for the two-connection pool.
      `rebuildUnderReplicatedChunks` + `findUnderReplicatedChunks` (`services/storage.ts`, sharing the
      new `addChunkCopy` primitive with the evacuation path), `checkAccountGrants`
      (`services/accountLinks.ts`) on a new tri-state `checkGrant` in the Drive client, and
      `sweepAbandonedUploads` (`services/upload.ts`) with `UPLOAD_EXPIRY_MS` = 24h on the tus store.
      17 new tests; suite is 83 passing across 9 files. Verified live: the endpoint returns 401 for a
      missing/wrong/mis-schemed credential and 202 for the right one, all three jobs drained cleanly,
      server killed and port 3000 freed. `ARCHITECTURE.md` §2, §7, §8, §9 and `.env.example` updated.

      **Design notes.** `checkGrant` returns `ok`/`revoked`/`unreachable` instead of throwing, so a
      Google outage cannot flip the whole pool to "permission expired" — only a positive 400/401
      rejection marks an account, and it un-marks one that starts working again. The rebuild scan
      counts locations through a `left join` so a chunk that has lost *every* copy is found rather
      than hidden; those are reported as unrecoverable instead of retried forever. Swept reservations
      are marked `error`, not deleted, so the allowance returns *and* the member finds out.

      **Two test-infrastructure fixes this forced.** The suite now runs `fileParallelism: false`:
      the allocator and the removal preflight legitimately read the whole `google_accounts` table, so
      two files creating pooled accounts concurrently always interfere. And `lib/testFixtures.ts`
      reaps stray `test-`prefixed fixtures at the start of the pool-wide tests — a crashed run used to
      leave synthetic accounts behind that silently broke the *next* run until the database was cleaned
      by hand. My first draft of the housekeeping teardown also did `delete from jobs where type =
      'upload'`, which would have wiped the dev database's whole upload history; it is scoped to its
      own nodes now.

`CRON_SECRET` is reserved in `.env.example:83` and read by nothing. `ARCHITECTURE.md` §8
"Implementation status" names the three consequences, all still live:

- **Rebuild scan** — chunks with fewer than `REPLICA_COUNT` locations (`REPLICA_COUNT` is at
  `backend/src/services/storage.ts:21`) are never re-replicated. `ARCHITECTURE.md` §7's rebuild has
  no trigger.
- **Token-expiry check** — an account whose refresh token has lapsed is never marked `revoked`, so
  the admin learns about it from a failed upload instead of the Accounts page.
- **Abandoned reservations** — `@tus/server`'s `cleanUpExpiredUploads()` is never called, and a
  `pending` node left behind by a browser that vanished mid-transfer keeps counting against the
  member's allowance indefinitely.

Build: one authenticated endpoint that the external cron pinger hits (`ARCHITECTURE.md` §9 — the
call both wakes a sleeping instance and triggers what's due), which enqueues the three jobs rather
than doing the work inline (`AGENTS.md` §2 #7). Authenticate on `CRON_SECRET` by constant-time
comparison, never log it, and keep it out of every response.

Governed by: `ARCHITECTURE.md` §7, §8 "Implementation status", §9 · `AGENTS.md` §2 #5, #7.

Done when: the endpoint rejects a wrong or missing secret, enqueues all three jobs on a correct one,
the rebuild job restores a chunk that is down to one copy, the expiry check flips a lapsed account
to `revoked`, and the sweep releases a stale `pending` node. New env usage documented in
`.env.example` and `ARCHITECTURE.md` §8.

---

## 4 — Real pool-health figures on the admin overview

> *File moved 2026-07-28.* `pages/Health.tsx` is now `pages/Overview.tsx` and the route is
> `/overview` — the docs always called this screen the admin overview, and the design pass made the
> label, the file and the URL agree. The two attention items described below are unchanged; they are
> the redundancy pair in `attentionItems`. Paths below are left as they were written.

- [x] **Replace the hardcoded under-replicated count** — done 2026-07-27. `countRedundancyGaps`
      (`services/storage.ts`) counts *files* with a chunk below `REPLICA_COUNT`, and separately those
      with a chunk that has no copy at all; served by `GET /api/accounts/pool-health` and rendered as
      two ordered attention items in `pages/Health.tsx`, replacing `UNDER_REPLICATED_COUNT = 0`.
      2 new tests (85 passing across 9 files). Verified live as the signed-in seeded admin:
      `GET /api/accounts/pool-health` → `200 {"underReplicatedFiles":0,"unrecoverableFiles":0}`, which
      also proves the route isn't swallowed by `GET /:id` — it has to stay registered above it, and
      that is now commented in the route and documented in `ARCHITECTURE.md` §8. Server killed, port
      freed. Frontend `build` passes.

      **Note.** The two counts overlap (a file with a missing piece is also under-replicated), so the
      overview subtracts one from the other rather than reporting the same file twice, and leads with
      the worse sentence. Screen 9 names only "files in only one copy"; a file with *no* copy left is a
      distinct and worse problem that the data model permits, so it gets its own line rather than being
      folded into the softer one.

      *Found while verifying, deliberately not fixed (out of scope):* `GET /api/accounts/not-a-uuid`
      answers **500 INTERNAL_ERROR**, not 400. A `ZodError` from `idParamSchema.parse` isn't an
      `AppError`, so `errorHandler` (`lib/errors.ts`) falls through to its 500 branch and logs a full
      stack for what is just a malformed client request. This affects every route that validates params
      or bodies with zod, not only this one. Nothing leaks — the response body is the generic message —
      but the status is wrong and the logs are noisy. Fold into task 8. *(Became task 6b; fixed there.)*

`frontend/src/pages/Health.tsx:22` hardcodes `UNDER_REPLICATED_COUNT = 0`, with a comment saying
files only gain a second copy once the job runner exists. The job runner exists. Screen 9 requires
"files that currently exist in only one copy" as a real sentence with a real number, and an admin
being told zero when it isn't is worse than being told nothing.

Build: expose the count from the same query task 3's rebuild scan uses (below `REPLICA_COUNT`
locations, grouped to distinct nodes), admin-only, and render it in the "needs attention" list with
its action. Do task 3 first so there is one query and not two.

Governed by: `Screens.md` Screen 9 · `ARCHITECTURE.md` §7, §8 · `DESIGN.md` §4.4, §5 ("admin
surfaces are diagnostic").

Done when: the overview shows the true count, the healthy case still renders the empty reassuring
state, and the number never appears for a member.

---

## 5 — Renew permission for a lapsed account

- [x] **Un-stub `POST /api/accounts/:id/renew` and wire Screen 10's action** — done 2026-07-27.
      `startAccountRenewal` + `completeAccountRenewal` (`services/accountLinks.ts`) reuse the consent
      leg with a `login_hint` and a signed `renewAccountId` in the state (`lib/oauthState.ts`), and the
      return leg updates the existing row — new tokens, capacity re-read, status back to `active`.
      New `wrong_account` outcome. Frontend: `lib/useGoogleConsentPopup.ts` extracted from
      `AddAccount.tsx` and now shared with `Accounts.tsx`, plus `components/RenewPermissionDialog.tsx`.
      9 new tests in `services/accountRenewal.test.ts`; backend suite 94 passing across 10 files,
      frontend build and tests pass. Verified live: unauthenticated `401`, unknown account `404` with a
      plain-language message. Server killed, port freed. `ARCHITECTURE.md` §5 (new "Renewing a lapsed
      account" section) and §8 updated; the renew entry is out of "Deliberately not yet implemented".

      **Two judgment calls.** (1) `wrong_account` resolves a note §5 had carried since the linking flow
      was built: "wrong Google account" is undetectable when *adding* a Drive because nothing records
      which address to expect, but renewing knows exactly which address it wants — so the address is
      compared before anything is written and a mismatch is revoked at Google, not stored. Without that
      check a renewal could point a member's Drive at someone else's storage. (2) Screen 10 specifies
      the action but not the flow, and renewal has the same two-person handover Screen 11 is built
      around. Sending the admin straight to a pop-up would drop them into a sign-in for an account that
      isn't theirs, so `RenewPermissionDialog` stages it — named account, plain instruction, one primary
      action. That dialog is an addition beyond the literal spec and worth a look.

      *Also confirmed here:* the zod→500 issue logged under task 4 is real and bites during ordinary
      verification — `POST /accounts/1111...1111/renew` returned 500 because that id isn't a valid UUID
      variant, which briefly looked like a bug in this feature. Still filed under task 8. *(Became task
      6b; fixed there.)*

`backend/src/routes/accounts.ts:112` throws `NotImplementedError`. The mechanism already exists:
`buildConsentUrl` (`backend/src/drive/client.ts:59`) accepts a `loginHint`, and the whole two-leg
pop-up flow with its HMAC-signed `state` is built (`backend/src/services/accountLinks.ts`,
`backend/src/lib/oauthState.ts`). What's missing is the variant that updates an existing
`google_accounts` row in place — new tokens, status back to `active` — instead of inserting one, and
refuses when the returning consent is for a different Google address than the row it's renewing.

Frontend: `frontend/src/pages/Accounts.tsx` already renders "Renew permission" for a lapsed account
and already documents that it 501s; `frontend/src/api/accounts.ts:34` carries the same note. Wire
both to the working route and drop the notes.

Governed by: `Screens.md` Screen 10 · `ARCHITECTURE.md` §5, §8 ("Deliberately not yet implemented"
— remove the entry in the same change) · `AGENTS.md` §2 #11 (admin-only throughout).

Done when: renewing a lapsed account restores it to `active` without re-linking, a consent for the
wrong Google address is refused with a distinguishable outcome code, and no token crosses the
bridge page.

---

## 6 — Screen 3: choose your own password

- [x] **Force a temp-password holder to set their own before anything else** — done 2026-07-27.
      Migration `0003` adds `users.must_change_password` (default `false`, so nobody existing is locked
      out). Set by `createMember` and `resetMemberPassword`; cleared only by `POST /api/me/password`
      (`services/users.ts` → Better Auth's own `changePassword`, so the hash format stays owned by one
      place). `requireSession` now refuses every route with a distinct `PASSWORD_CHANGE_REQUIRED` 403
      while the flag is set; `/api/me` alone stays reachable via
      `requireSessionAllowingPasswordChange`. Frontend: `pages/SetPassword.tsx` rendered *instead of*
      the Outlet in `App.tsx` (no shell behind it, every route covered), and
      `lib/pendingCredential.ts` carries the just-typed password one navigation, memory only.
      6 new tests; backend 100 passing across 11 files. `ARCHITECTURE.md` §4, §5, §8 updated.

      Verified live end to end: gated member gets 403 on `/api/spaces`, 200 on `/api/me` with
      `mustChangePassword: true`; a wrong current password gives 401 and leaves the gate up; setting the
      password gives 204, **the session survives**, and the flag reads false. Server killed, port freed.

      **A defect of mine this caught.** First cut called `changePassword` with `revokeOtherSessions` and
      returned a bare 204 — which silently dropped Better Auth's rotated `Set-Cookie`, so the member was
      signed out the instant they finished setting themselves up. The service now returns those cookies
      and the route forwards them. Also: with `asResponse: true` a rejected password comes back as a
      status rather than a throw, so the flag would have been cleared for a password that was never
      accepted; that is checked explicitly now.

      *Found while verifying, NOT fixed — pre-existing and worse than it looks:* **an admin cannot
      remove any member.** `DELETE /api/members/:id` answers `409 "Couldn't remove that member."` for
      every member who has ever existed, because `spaces.owner_user_id` → `users.id` is `ON DELETE
      RESTRICT` while `users.id` cascades from Better Auth's `user` — and every member gets a starter
      space the moment they are created (`auth/index.ts` `ensureStarterSpace`). So the cascade always
      hits the restrict. `nodes.owner_user_id` is `ON DELETE RESTRICT` too, so a member with files would
      be blocked a second way. Screens.md Screen 13 and Screen 14 both offer "remove" as a plain action.
      This has been broken since spaces shipped. It needs a product decision — what *should* happen to a
      departing member's files and spaces — so it is not a drive-by fix. **Worth pulling forward.**

Entirely absent. `createMember` and `resetMemberPassword` (`backend/src/services/members.ts`) hand
the admin a one-time temporary password, and `Screens.md` Screen 13 promises "the member will be
required to choose their own password the first time they log in" — nothing enforces that. There is
no flag, no endpoint, and no route gate, so a temp password works indefinitely.

Build: a `must_change_password` flag on `users` (migration), set when a member is created and when
an admin resets a password, cleared when the member sets their own; an endpoint that sets it for the
session's own user only; and a gate that renders Screen 3 with no way past it — no navigation, no
app shell behind it — for a session carrying the flag. Members created before the migration must not
be locked out: default the column so existing rows read as "already chosen".

Governed by: `Screens.md` Screen 3, Screen 13 (part two), Screen 14 ("reuse that exact pattern") ·
`ARCHITECTURE.md` §4 (`users`), §5 · `AGENTS.md` §2 #4, §12 "fail safe".

Done when: a freshly created member is held on Screen 3 until they set a password, an admin reset
puts them back there, every other route redirects to it while the flag is set, and tests cover the
gate.

---

## 6a — Make removing a member possible

- [x] **Delete a departing member and everything they own** — done 2026-07-27. `removeMember`
      (`services/members.ts`) now reads the member's chunk locations first
      (`collectOwnerStoredLocations`, `services/storage.ts` — one join through `nodes` rather than an
      `in (…)` list of every node id), deletes their tree and their spaces in one transaction, hands the
      identity to Better Auth, then queues the Drive cleanup in batches of 200 via a
      `scheduleChunkCleanup` now exported from `services/nodes.ts`. Frontend:
      `components/RemoveMemberDialog.tsx` replaces the plain `ConfirmDialog` on both Screen 13
      (`pages/Members.tsx`) and Screen 14 (`pages/MemberDetail.tsx`). 6 new backend tests
      (`services/members.test.ts`, plus one in `accounts.test.ts`); suite is 106 passing across 12 files,
      frontend typecheck/lint/build/tests clean. `ARCHITECTURE.md` §3 (new "Removing a member"), §4
      (both `owner_user_id` restricts, the credit-back figure) and §8 (`/api/members/*` spelled out,
      implementation status) updated.

      Verified live as the seeded admin: creating a member then `DELETE /api/members/:id` → **204**
      (that member already had a starter space, which is exactly what used to make this `409`), gone from
      `GET /api/members` afterwards, `DELETE` on the only admin → `409 "At least one admin must remain."`,
      an unknown id → `404 "That member no longer exists."`, and every `GET /api/accounts` row carries
      the new `ownerUserId`. Server killed, nothing listening on port 3000.

      **Two judgment calls worth your eyes.** (1) **A member who linked a pooled Drive cannot be
      removed** — it is refused with a message naming the Drive. That Drive holds copies of *other*
      members' files, and taking it out of the pool means task 2's evacuation, which is slow and can
      legitimately refuse for lack of room; burying that inside a confirmation about somebody's account
      would be dishonest. `google_accounts.owner_user_id` is `RESTRICT` too, so the alternative was a
      500. (2) **The dialog states bytes but no file count.** The plan said "how many files, how much
      storage", but Screen 14 is explicit that the admin's interface must never reveal what a member has
      stored — "not their names, not their types, not their folder structure, **not a count**". Bytes are
      already on both screens; a count is not. The docs win (`AGENTS.md` §2 #1), so the count is out.
      Also: the dialog itself follows **Screen 12's** shape (type the name, block outright, state the
      consequence) where Screens 13 and 14 only say "remove" — an addition beyond the literal spec, made
      because the two actions are equally irreversible.

      *Also fixed here, folded in as this task's entry said to:* the 16-byte credit-back drift noted
      under task 2. `collectStoredLocations` returned `chunks.size_bytes` (plaintext) while `commitChunks`
      charges the ciphertext length, so the pool's books drifted up by the GCM tag on every deleted copy.
      It now adds the tag back on, which fixes `deleteNode` and `bulkDelete` at the same time. Drop it
      from task 8.

`DELETE /api/members/:id` used to answer `409` for **every** member, always. `spaces.owner_user_id`
→ `users.id` is `ON DELETE RESTRICT`, `users.id` cascades from Better Auth's `user`, and every member
gets a starter space at creation (`auth/index.ts` `ensureStarterSpace`) — so the cascade always hits the
restrict. `nodes.owner_user_id` is `RESTRICT` as well, blocking anyone with files a second way. Screens
13 and 14 both offer "remove" as a plain action. Broken since spaces shipped; found on 2026-07-27 while
verifying task 6.

**Decided behaviour (user, 2026-07-27): removing a member deletes everything they own.** Their spaces,
their whole file tree, and their chunk copies queued for removal from the pool. One deliberate
destructive act — so it confirms the way Screen 12 does, by making the admin type the member's name,
and states plainly what is about to go (how many files, how much storage).

Order matters and mirrors `deleteNode` (`services/nodes.ts`): read the chunk locations *before* deleting
anything, because `chunks` cascades from `nodes` and would take the only record of them with it; delete
the tree rows and spaces in one transaction; then queue the Drive cleanup, because talking to Google
belongs nowhere near an HTTP handler (`AGENTS.md` §2 #7). The existing "at least one admin must remain"
guard stays. Credit the pool's books back as the copies go — and use the **ciphertext** length, which is
the drift noted under task 2.

Governed by: `Screens.md` Screen 13, Screen 14 · `ARCHITECTURE.md` §3 "Delete", §4 (`spaces`, `nodes`)
· `DESIGN.md` §4.4, §5 ("safe by default": destructive actions confirm and explain).

Done when: an admin can remove a member who has files and spaces; the confirmation states what will be
destroyed and requires their name typed; the last admin still can't be removed; the member's chunk
copies are queued for removal and the accounts credited back; tests cover the happy path, the
last-admin guard, and that another member's data is untouched.

---

## 6b — Malformed input should be 400, not 500

- [x] **Map `ZodError` to a 400 in the central error handler** — done 2026-07-27. `errorHandler`
      (`lib/errors.ts`) now translates a `ZodError` into `BadRequestError`'s shape with a single fixed
      sentence (`MALFORMED_INPUT_MESSAGE`) and **no** log line at any level; the 500 branch is untouched
      and still logs. 8 new tests (`lib/errors.test.ts`, pure unit — no database, no server); suite is
      114 passing across 13 files. `ARCHITECTURE.md` §8 gained an "Errors" paragraph describing the
      envelope and this translation.

      Verified live as the seeded admin: both of the requests that had returned `500` while verifying
      tasks 4 and 5 now answer `400` — `GET /api/accounts/not-a-uuid` and
      `POST /api/accounts/1111…1111/renew` — as do a malformed body (`POST /api/members` with a bad
      email, an unknown role and a negative quota), `PATCH /api/spaces/also-not-a-uuid` and
      `POST /api/me/password` with a too-short password. The server log stayed clean: no stack trace, no
      `Unhandled error` line. And the shapes that must *not* have moved didn't — a well-formed id that
      isn't there is still `404 "Account not found."`, and a real refusal is still its own conflict.
      Server killed, nothing listening on port 3000.

      **Two decisions.** (1) **Zod's `issues` are dropped, not relayed** — they carry field paths and
      schema constraints (internals, `AGENTS.md` §7) and they echo the rejected value straight back. One
      of the tests asserts the response contains none of `refreshToken`, `uuid`, `invalid_type`,
      `too_small`, `issues` or the offending value, so relaying them later would fail loudly. (2)
      **Nothing is logged.** The task said "nothing at `error` level"; I logged nothing at all, because
      every other 4xx here — not-found, conflict, over-quota — already passes silently, and a `400` is
      the same kind of thing. Say the word if you'd rather have a `warn` with the method and path.

A `ZodError` from any `.parse()` at a route boundary isn't an `AppError`, so `errorHandler`
(`lib/errors.ts`) falls through to its 500 branch and logs a full stack trace for what is just a client
sending a bad id. Confirmed live twice: `GET /api/accounts/not-a-uuid` and
`POST /api/accounts/1111-…-1111/renew` both answer `500 INTERNAL_ERROR`. It affects every route that
validates params, query or body — which is all of them.

Nothing leaks today (the body is the generic message), but the status is wrong, it will make production
logs look like the server is failing when it isn't, and it cost real time twice during verification of
tasks 4 and 5.

Map it to `BadRequestError`'s shape. Do **not** put Zod's own message or path in the response — those
name internal field structure; a fixed plain-language message is enough, and `AGENTS.md` §7 says never
leak internals. Nothing should be logged at `error` level for a client mistake.

Governed by: `AGENTS.md` §7 ("validate all external input at the boundary", "never leak internals"),
§2 #5 · `DESIGN.md` §6.5 (plain-language errors).

Done when: a malformed id or body answers `400` with a safe message and no stack trace in the log, a
genuine server fault still answers `500` and still logs, and a test covers both.

---

## 7 — Resolve the open questions and reconcile the docs

- [x] **Close `DESIGN.md` §7, reconcile Screen 1, move the palette** — done 2026-07-27. All four pieces:

      1. **`/signup` stays public** — the human's decision, asked rather than picked (`AGENTS.md` §11).
         Recorded in `DESIGN.md` §8 with the reasoning: it costs nothing to keep, it gives the household
         a route that doesn't need the admin at a keyboard, and it grants nothing — a self-signup is
         always a `member`, with no promotion path and no promotion endpoint. Nothing to implement; the
         decision was "document it as deliberate", so the code is unchanged.
      2. **The 5 GiB default stays, promoted from placeholder to chosen value** — also the human's call.
         `DESIGN.md` §8 records why (enough to actually use the vault before the admin grants anything,
         and an allowance is a promise rather than a reservation, so it commits no storage). The comment
         on `DEFAULT_MEMBER_QUOTA_BYTES` in `auth/index.ts` no longer calls it a placeholder or points at
         a now-empty §7.
      3. **Screen 1 reconciled** — retitled *First run* → *Sign up*, with a note above it stating the
         contradiction and its resolution outright. The old body ("the very first time PineVault is
         opened, when the app has no users at all. Whoever registers here becomes the administrator",
         plus a three-step onboarding checklist) described a screen that cannot exist under the
         seeded-admin decision. Rewritten to describe what actually ships: the public sign-up that
         creates a **member**, reached from the log-in screen, with no path to the admin role.
      4. **The palette moved into `DESIGN.md` §6.2** — transcribed from `tokens.css` and checked value by
         value: surfaces, text, lines, accent and the four semantic colours with their tints, in both
         modes, plus the type scale (14px body, tabular lining numerals), the 4px space scale, radii,
         the border-not-shadow rule, the focus ring and the motion tokens. The old palette (`#F7F8F6`,
         `#2F6B4F`, 6px radii, 1rem body) is gone, with a line saying it was superseded and when.
         `Screens.md`'s preamble and `tokens.css`'s header both stop claiming to supersede §6.2.

      `DESIGN.md` §7 now reads "None open" and keeps its purpose stated for the next question.

      **Two things I corrected in passing, both the same contradiction as #3.** `DESIGN.md` §4.1 step 1
      still read "Admin creates their account (first user becomes admin)" — §8 called it superseded but
      the line itself still described the impossible step, so it now reads "Admin logs in" with the
      correction noted in place. And the shipped signup page's own copy said "storing **and sharing**
      files with your household", which is wrong twice over: PineVault has no sharing, public links or
      comments (`Screens.md` universal rules) and each member's files are private to them (`DESIGN.md`
      §2). Reworded to match Screen 1's new body.

      Verified: backend typecheck/lint/build clean and 114 tests passing across 13 files; frontend
      typecheck/lint/build/tests clean. No server was started for this one — it is documentation plus two
      strings.

Three pieces of drift, all of which make the docs less trustworthy the longer they sit:

1. **Is `/signup` public?** (`DESIGN.md` §7.) It works today and mints a `member`. Neither
   documented flow uses it — the admin is seeded from the environment (`DESIGN.md` §8) and members
   are created from Screen 13. This is a product decision: **ask the human, don't pick.** Then
   implement the answer (close it, gate it, or document it as deliberate) and record it in
   `DESIGN.md` §8 with the reasoning.
2. **The 5 GiB self-signup default** (`backend/src/auth/index.ts:18`) is a flagged placeholder. It
   becomes moot if signup closes; if it stays, it needs a real, documented value.
3. **`Screens.md` Screen 1 is unbuildable as written** — "whoever registers here becomes the
   administrator" directly contradicts `DESIGN.md` §8's env-seeded admin with no promotion path.
   Reconcile it in `Screens.md` deliberately and say so (`AGENTS.md` §2 #1).
4. **The palette.** `Screens.md`'s preamble says its palette supersedes `DESIGN.md` §6.2 and to
   update `DESIGN.md` once signed off. `frontend/src/styles/tokens.css` already uses the new one;
   `DESIGN.md` §6.2 still lists the old (`#F7F8F6`, `#2F6B4F`). Move the shipped palette into
   `DESIGN.md` §6.2 so the docs describe the code.

Governed by: `DESIGN.md` §7, §8, §6.2 · `AGENTS.md` §2 #1, §8, §11 ("surface the open question and
ask").

Done when: §7 is empty, §8 records each resolution and its reason, §6.2 matches `tokens.css`, and
`Screens.md` Screen 1 no longer contradicts the seeded-admin decision.

---

## 8 — Tests for the risky backend paths

- [x] **Cover storage, download authorization, account linking, members** — done 2026-07-27.
      **44 new tests in three new files, plus 13 added to `services/members.test.ts`**; the suite is now
      **171 passing across 16 files** (was 114 across 13). Backend typecheck/lint/build clean. No test
      needs real Google credentials — every one mocks `@/drive/client`.

      - **`services/storage.test.ts` (15)** — the allocator picks the two Drives with the most free
        space, never the same Drive twice (and gives each copy a distinct remote name), treats a Drive
        with *exactly* enough room as eligible and one a byte short as not. Then the rule that matters:
        **refuse, don't degrade** — one Drive with room, a pool where the second Drive's permission has
        lapsed, and an empty pool all refuse, and crucially `uploadChunk` is asserted *not* to have been
        called, because a single stored copy is the failure mode the rule exists to prevent. Plus the
        books: charged at the ciphertext length, credited back by the same figure, never below zero, and
        **not credited when Drive refuses the delete** — that copy is still occupying space.
        `rollbackPlacements` removes what reached Drive and credits nothing. And `fetchChunkBlob` falls
        through to the second copy when the first Drive fails, which is the entire point of having one.
      - **`routes/download.test.ts` (11)** — the IDOR this task existed for, tested **over HTTP** rather
        than against the service, because that is where the bug would live: `getOwnedNode` refusing a
        foreign node (already covered in `nodes.test.ts`) is worth nothing if the route forgets to ask.
        Another member gets `404` — not `403` — **indistinguishable from a node that never existed**, and
        `downloadChunk` is asserted not to have been called, so not one byte was fetched on the way to
        refusing. No session and a tampered cookie both get `401`. The owner's own download returns the
        file **sealed and unsealed for real with the real master key**, two chunks reassembled in `index`
        order, with `Cache-Control: private, no-store`. Folder → 409, still-uploading → 409, a `ready`
        file with no content → 404, a malformed id → 400.
      - **`services/accountLinks.test.ts` (18)** — every outcome code the *link* flow can produce
        (`declined` both for `access_denied` and for Drive access unticked, `already_linked`,
        `no_offline_access`, `unreadable_quota`, `expired`, and `error` for a forged state, a missing
        code, and a state replayed into another admin's session). The success path asserts the refresh
        token is **sealed at rest and absent from the return value**. And the one this task named
        specifically: **a consent that can't be stored hands the grant back to Google** rather than
        abandoning a live credential nothing will ever clean up. `revokeAccountGrant` survives Google
        being unreachable without the token reaching the log.
      - **`services/members.test.ts` (+13)** — `createMember` applies the admin's role and quota over
        Better Auth's self-signup defaults, arms `must_change_password`, and returns a temp password that
        actually signs in. Then the credential discipline: it is **never stored readably, never on the
        roster, never logged** (console spies assert the string appears in nothing), and different for
        every member and every reset. `resetMemberPassword` invalidates what it replaced and puts the
        member back on Screen 3. `updateQuota` changes the allowance without touching the role, and
        `usedBytes` is derived from the tree rather than a stored counter.

      **Two notes.** No new dependency was added — there is no supertest here, so `download.test.ts`
      mounts the real router, the real `requireSession` and the real error handler on an **ephemeral
      port** and closes it in `afterAll` (golden rule §2 #2; nothing was listening afterwards, checked).
      And one branch is deliberately uncovered: `completeAccountLink`'s `already_linked` *race* arm, the
      one reached when a duplicate Drive is inserted between the pre-check and the insert. It cannot be
      provoked without a real concurrent writer, and both the pre-check arm and the neighbouring
      revoke-on-failure arm are covered, so the untested part is a single `if` on a Postgres error code.

`AGENTS.md` §12 names exactly where bugs are dangerous: "auth, authorization checks, quota
enforcement, chunk/location mapping, and token handling". Present today:
`lib/crypto`, `lib/chunkCrypto`, `lib/oauthState`, `services/nodes`, `services/spaces`,
`services/upload`. Missing, in descending risk order:

- **`services/storage.ts`** — allocation (most free space, never twice onto the same account), the
  refuse-don't-degrade rule when fewer than `REPLICA_COUNT` accounts have room, and
  `rollbackPlacements`. (The `used_bytes` credit-back arithmetic was fixed and covered under task 6a.)
- **`routes/download.ts`** — that a node belonging to another member is refused (`AGENTS.md` §2 #4;
  its absence is the IDOR the golden rule exists to prevent).
- **`services/accountLinks.ts`** — each outcome code, and that a consent which can't be stored has
  its grant revoked rather than abandoned.
- **`services/members.ts`** — role and quota changes, and that a temp password is never returned
  twice or logged.

Do this after tasks 1–6 so the new behaviour is covered by the same pass.

Governed by: `AGENTS.md` §9, §12.

Done when: each bullet has tests, `pnpm test` passes, and no test needs real Google credentials
(`AGENTS.md` §11 — describe what's needed rather than faking it).

---

## 9 — Unblock the frontend test suite

- [x] **Node ≥ 20.19, then component tests** — done 2026-07-27, unblocked the moment the user upgraded to
      **Node 24.18.0**. Re-probed first: jsdom now loads, and the backend's native `@node-rs/argon2` still
      loads across the major-version jump, so the **backend suite was re-run and is still 171 passing
      across 16 files** on the new runtime. Then `@testing-library/react` + `@testing-library/dom` added
      as `frontend/` devDependencies (pre-approved), a `vitest.setup.ts` registering `cleanup` (not
      automatic here, because this project keeps vitest's `globals` off), and **38 new tests in three
      files — the frontend suite is now 44 across 4** (was 6 in 1). Frontend typecheck/lint/build/tests
      all clean.

      - **`components/UploadTray.test.tsx` (10)** — Screen 6's over-allowance refusal. The refusal carries
        its arithmetic, and **names the right one of the two limits**: `account` says "in your allowance"
        and offers no remedy, because the member can't change the admin's figure; `space` says "in this
        space" *and* adds the actionable sentence, because that one they set themselves. Each asserts the
        other's wording is absent. Plus: a refused row has no progress bar and no controls (it never
        started), and is **excluded from the batch summary** — "1 of 1", not "1 of 2", and its 900 MB not
        counted as bytes still to send.
      - **`App.test.tsx` (17)** — both route gates. `RequireAdmin` is checked over all five admin routes
        in both directions, and separately that a member can still reach their own files, since bouncing
        them off everything would be a different bug the first assertion wouldn't catch. The password gate
        is checked for the property that matters: it **replaces** the route rather than layering over it,
        so the page they asked for is asserted *absent* — no app shell behind it, nothing to navigate back
        to — and it covers admin routes too.
      - **`pages/SetPassword.test.tsx` (11)** — Screen 3, and the single-use handoff behind it. Validation
        never spends the handed-over password, so a typo doesn't strand the member; a reload (no pending
        value) fails closed to "log in once more" rather than to a broken form; a server refusal keeps the
        gate up and `onDone` uncalled; and the handed-over password never reaches the DOM.

      **Two notes.** No `@testing-library/jest-dom` — only `@testing-library/react` was approved, so these
      use plain vitest matchers with Testing Library's queries (`getBy*` throws, so it is already an
      assertion). And `frontend/package.json` now says `engines.node: ">=20.19"` instead of `">=20"`,
      which is the real floor: below it jsdom can't load and no component test can run. The backend still
      genuinely works on 20.x and is left at `">=20"`.

      *One assertion of mine that was wrong, corrected rather than worked around:* I first asserted the
      **new** password never appears in the DOM. It does, as its own `type="password"` input's value —
      which is where every password field in every browser keeps what is being typed. That was a false
      property; the test now asserts only the thing that would be a real leak, the **handed-over**
      password, which has no field of its own and must never acquire one.

`frontend/` has one test file (`src/lib/accountLinkMessage.test.ts`). Component tests cannot start
at all. The Node upgrade is the user's to make — **ask, don't attempt it.** Once it's done, cover the
risky UI: the over-allowance upload refusal (Screen 6), the admin-only route gate (`App.tsx`
`RequireAdmin`), and task 6's password gate.

**Diagnosis confirmed 2026-07-27, and the earlier note was imprecise.** It is not a declared engine
check. `vitest.config.ts` already sets `environment: 'jsdom'` globally, and starting a worker that
loads it fails with:

```
Error: require() of ES Module .../@exodus/bytes/encoding-lite.js
from .../html-encoding-sniffer@6.0.0/lib/html-encoding-sniffer.js not supported.
{ code: 'ERR_REQUIRE_ESM' }
```

`jsdom@29` → `html-encoding-sniffer@6` `require()`s an ESM-only module, which only works where
`require(esm)` is unflagged — Node **20.19**, or 22.12+. So the ≥ 20.19 requirement is right; the
mechanism is `require(esm)` support rather than a version assertion. This machine runs **20.12.2**.

The one existing test passes only because it opts out: `// @vitest-environment node` on its first
line. Nothing is silently working — the environment is simply never loaded.

Governed by: `AGENTS.md` §9, §12 · `DESIGN.md` §6.5 (the four states every data view must handle).

Done when: `pnpm test` in `frontend/` runs a component test successfully and the three areas above
are covered.

---

## 10 — Deployment run-through

- [ ] **Neon, Render, Google, cron pinger — and a restore test** — ⚠️ **PART DONE 2026-07-27; the
      remainder is BLOCKED ON THE USER, so SKIP THIS ONE** and take the next unchecked task. Box left
      unchecked deliberately: two of its three "done when" clauses can only be satisfied by someone with
      the credentials.

      **Done: the checklist.** `ARCHITECTURE.md` §9 gained a **"Deployment run-through"** subsection — nine
      steps in dependency order with every exact value, plus two honest subsections, "What was verified
      locally" and "What is still open, and why". It lives in §9 rather than in a new `DEPLOYMENT.md` on
      purpose: a fourth root doc would become a fourth authority, and the three-doc rule (`AGENTS.md`
      §2 #1) is worth more than the convenience.

      **Verified locally, for real** (server killed afterwards, nothing left on port 3000):
      `pnpm build` then `NODE_ENV=production pnpm start` boots the API *and* the job runner through tsx;
      all four route groups answer `401` unauthenticated; the cron endpoint refuses a missing, wrong and
      mis-schemed credential and answers `202 {"queued":[…3 jobs]}` for the right one — **and all three
      jobs were then observed reaching `completed` in pg-boss**, not merely accepted; migrations are
      consistent and applied (4 files, `drizzle-kit check` clean, 4 rows in `drizzle.__drizzle_migrations`,
      12 tables); and `VITE_API_BASE_URL` really is baked into the static bundle (built with a sentinel
      origin, found in `dist/assets/`, rebuilt with defaults).

      **One deploy-readiness audit worth keeping:** a script compared every env var the code reads against
      every var `.env.example` declares, in both directions — **18 each way, exact match**. Worth re-running
      whenever a variable is added; the failure mode is a dashboard field nobody knows to fill in.

      **⚠️ One real blocker found, deliberately not fixed:** `config.ts` reads **`API_PORT`** (default 3000),
      but most free hosts inject **`PORT`** and expect the service to bind whatever it holds. If the host's
      port is fixed, setting `API_PORT` to it is enough. If it's dynamic, `apiPort` needs a
      `process.env.PORT` fallback — a one-line change I did not make, because which variable applies depends
      on the host and picking one would be inventing a fact (`AGENTS.md` §11). A service bound to the wrong
      port fails its health check with no other symptom, so this is the first thing to check on deploy.

      **⚠️ UPDATE 2026-07-27 (later): the restore test is no longer blocked.** The dev pool now holds
      **two real linked Google Drives** (15 GiB each, both `active`), and the two chunks stored there each
      have **exactly 2 copies** — so replication is demonstrably working against real Google, not just
      against a mocked client. That was the precondition this task was waiting on; only the *hosting*
      steps still need credentials. The restore test itself (upload, confirm two copies on two Drives,
      delete one copy out from under it, confirm the rebuild scan restores it, confirm the download still
      verifies) can now be run against the dev branch.

      **✅ AND IT HAS BEEN RUN — it passed.** Authorised by the user, run end to end against the real
      Drives with a 64 KiB file the test generated itself, so nothing pre-existing was touched: uploaded
      through the real tus endpoint → 1 chunk, **2 copies on 2 different Drives** → **one copy destroyed
      for real** (the Drive file deleted at Google *and* its `chunk_locations` row) → `POST
      /api/cron/housekeeping` → the rebuild scan **restored a second copy on the other Drive as a new
      Drive file** (asserted, so reusing the deleted file id would have failed) → **download byte-identical**
      (65536 bytes, `Cache-Control: private, no-store`) → test file deleted and every copy confirmed gone
      from both Drives. Server killed, port 3000 free. Full record in `ARCHITECTURE.md` §9 "The restore
      test — run for real".

      **Three things it taught, all recorded in §9.** (1) Deleting only the Drive file would have proved
      nothing — the rebuild scan counts `chunk_locations` rows, so a chunk whose bytes are gone but whose
      row survives still looks healthy, and **nothing in the system verifies that a Drive file still
      exists.** (2) Better Auth refuses a request with no `Origin` (`MISSING_OR_NULL_ORIGIN`), which a
      browser always sends and `fetch` does not. (3) One Drive's `used_bytes` ended ~2 KB above what the
      test explains. Every accounting path was then checked and they are symmetric (ciphertext charged,
      ciphertext credited, rollback credits nothing); the likely cause is that **pg-boss shares the
      database**, so jobs enqueued by earlier test runs were drained by the real job runner this test
      started — four `upload` jobs completed against the one it created. Unresolved, flagged rather than
      dismissed.

      **Still open — needs credentials an agent doesn't have** (`AGENTS.md` §10, §11): the Neon production
      branch, the hosted service, the Google Cloud project and OAuth client (including publishing the
      consent screen to **Production** — left in Testing it expires every refresh token after 7 days and
      silently breaks the pool), the cron pinger, and **the restore test**, which needs ≥2 linked Drives
      where the pool currently has **0**. The mechanism is covered by tests against a mocked Drive client,
      but a test with a mocked Google is **not** a restore test and §9 says so in those words. Backing up
      `MASTER_ENCRYPTION_KEY` is likewise the user's to do — it is the one value in the system with no
      recovery path.

`ARCHITECTURE.md` §9 describes the topology; none of it has been exercised. Needed: a Neon branch
for production, the Node web service with every secret set in the dashboard, `pnpm db:migrate` and
`pnpm db:seed` run against it, `GOOGLE_OAUTH_REDIRECT_URI` registered on the Google OAuth client for
that origin, the consent screen published to **Production** (a screen left in Testing expires
refresh tokens after 7 days and silently breaks the whole pool — `ARCHITECTURE.md` §5), the static
frontend build pointed at the backend origin, and the external cron pinger wired to task 3's
endpoint.

This task needs credentials and accounts an agent doesn't have. Produce the checklist and the exact
values required, run whatever can be verified locally, and stop at anything needing real credentials
(`AGENTS.md` §10, §11).

Then the part `ARCHITECTURE.md` §7 insists on: **test restore before trusting anything
irreplaceable.** Upload a file, confirm two copies land on two different accounts, delete one
account's copy out from under it, and confirm the rebuild puts it back and the download still
verifies.

Governed by: `ARCHITECTURE.md` §5 (OAuth gotchas), §7, §9 · `AGENTS.md` §2 #2, §10.

Done when: the checklist is written, the restore test has been run end to end, and
`MASTER_ENCRYPTION_KEY` is backed up somewhere the user controls (`ARCHITECTURE.md` §9 — rotating it
makes every stored file undecryptable).

---

## 11 — PWA phase

- [x] **`vite-plugin-pwa`: installable, offline shell, background-sync uploads** — done 2026-07-27.
      `vite-plugin-pwa@1.3.0` added; every option name verified against the shipped
      `vite-plugin-pwa` and `workbox-build@7.4.1` type definitions rather than from the docs prose or
      memory (`AGENTS.md` §11 names this library specifically). **37 new frontend tests — the suite is 81
      across 7 files** (was 44 across 4). Typecheck, lint, build and tests clean in both projects.

      **The decision that shaped everything else: the service worker never touches `/api`.** Cache Storage
      is scoped to the *origin, not the session*, so an API response cached while one member is signed in
      is still there, and still servable, after they sign out and somebody else in the household signs in
      on the same browser — and a service worker outlives the page, making it the worst place to reason
      about whose data it holds. That is the cross-member access golden rule §2 #4 exists to prevent, so
      the restrictive option won (`AGENTS.md` §12). **Verified in the generated output, not asserted:**
      `dist/sw.js` contains exactly **one** `registerRoute` (the navigation route, with
      `denylist:[/^\/api\//]`), **zero** runtime-caching strategies are bundled at all (NetworkFirst,
      CacheFirst, StaleWhileRevalidate, NetworkOnly all absent from `sw.js` and `workbox-*.js`), and the
      precache manifest is 7 static files with no `/api` URL and nothing user-specific.

      The two offline capabilities therefore live in app code, where a user id is in scope:
      - **`lib/offlineMetadata.ts`** — keyed by the signed-in member, cleared on sign-out *even when the
        sign-out request fails* (that half of the promise needs no network). A member swapped without
        signing out is caught by comparing the id the server returns against the id the cache belongs to,
        which works because **you cannot sign in offline**. Used only on `OfflineError` — a new error type
        in `api/client.ts` for "the request never got an answer" — and **never on a `401`**, which would
        render a revoked session as signed in.
      - **`lib/offlineUploadQueue.ts`** + `lib/indexedDbUploadStore.ts` — holds the file and destination,
        drains on reconnect, one at a time, scoped to the member who queued it. The rules live in a module
        with storage behind an interface so they are testable; jsdom has no IndexedDB, so anything written
        inside the adapter could not have been tested without a browser or another dependency.

      *Deviation from `ARCHITECTURE.md` §2, reconciled there rather than left to disagree:* it named
      **Workbox Background Sync** for uploads, which is the wrong tool. Background Sync replays individual
      failed requests; a PineVault upload is a tus session (`POST` then `PATCH`es), so replaying one failed
      `PATCH` out of sequence without the file cannot resume anything, and the body is a stream the sync
      queue cannot store.

      **Three things needing your eye.** (1) **The app icon is a placeholder** — a plain accent-green
      rounded square, generated with Node's `zlib` so no image dependency was added. Nothing in the three
      docs specifies an app icon and Screens.md tells the auth card to "resist adding a pine tree or any
      mark", so designing a logo here would have been inventing product identity. It makes the app
      installable and is meant to be replaced. (2) **A `queued` upload state** was added to Screen 6/8's
      tray, noted in `Screens.md`; reusing `waiting` would have read as "moving shortly" rather than
      "nothing until your connection returns". (3) `frontend/package.json` gained `vite-plugin-pwa` —
      pre-approved by `AGENTS.md` §3, so no fresh permission, but it is a real new dependency.

      **What still needs a browser.** The build output proves the service worker's shape and the manifest's
      completeness, and the tests prove the queue and cache rules. But *installing* the app, *opening* it
      with the network off, and watching a queued upload drain on reconnect are browser behaviours — no
      amount of Node can verify them. Docs updated: `ARCHITECTURE.md` §2 (a new "How offline is done"
      section) and §9 (three PWA hosting requirements), `AGENTS.md` §3, `DESIGN.md` §5, `Screens.md`.

Deliberately last. `DESIGN.md` §5 — "ship a solid responsive web app first"; `AGENTS.md` §3 — "added
in a later phase, not MVP". Offline means the app opens and shows cached metadata and queues
uploads, explicitly **not** gigabytes of files available offline (`ARCHITECTURE.md` §2).

`vite-plugin-pwa` is a new dependency, but a stack choice already made in `AGENTS.md` §3, so it
needs no fresh approval. Verify its current API against real documentation before use
(`AGENTS.md` §11 names it among the fast-moving libraries).

Governed by: `AGENTS.md` §3 · `ARCHITECTURE.md` §2 · `DESIGN.md` §5.

Done when: the app installs, opens offline showing cached metadata, queues an upload made offline
and drains it on reconnect, and no cached response leaks another member's data.

---

## Answered open questions, and what came of them — 2026-07-27

Four decisions I had been carrying as flagged judgment calls. All four asked and answered; the queue
itself is unchanged, so these are recorded here rather than as new numbered tasks.

- [x] **The listen port: `API_PORT` → `PORT` → 3000.** Decided: add the fallback. `config.ts` now resolves
      in that order, so a host that assigns a port per deploy needs no configuration and a local `.env`
      still wins during development. `.env.example` and `ARCHITECTURE.md` §9 updated — §9's table now says
      "usually leave unset", and the port note is a statement of behaviour rather than a warning to check.
      This was the one thing found in task 10 that would have failed a deploy outright.

- [x] **The app icon stays a placeholder.** Decided: keep the plain accent-green square. Recorded in
      `ARCHITECTURE.md` §2 as a *knowing* placeholder, with the reasoning — nothing in the three docs
      specifies an icon and `Screens.md` tells the auth card to resist adding a mark, so a logo would be
      invented identity. Written down precisely so it doesn't become the brand by default.

- [x] **Removing a member who owns a pooled Drive stays a refusal.** Decided: keep it, against cascading
      into the evacuation. Recorded in `ARCHITECTURE.md` §3 with the losing alternative stated, because the
      argument is the useful part: cascading would make removing a person asynchronous, still able to fail
      hours later for lack of room, with their row lingering in the roster meanwhile.

- [x] **Screen 10 gains a fourth state, "Leaving the pool"** — the substantial one. Migration `0004` adds
      `leaving` to `account_status`; `beginAccountRemoval` sets it before queueing and **puts it back to
      `active` if the queue can't be reached**, so the status never claims a departure nothing is carrying
      out. Frontend: an `info`-toned pill (not warning or danger — the operation is going to plan), a note
      saying how many files are still being rebuilt and that the Drive takes on no new ones, and the
      destructive button renamed to "Continue removing", since pressing it again is how a stalled
      evacuation is nudged along. 14 new tests (13 in a new `PoolAccountCard.test.tsx`, 1 in
      `accounts.test.ts`); suites are **backend 172 / 16 files, frontend 94 / 8**.

      **The part worth more than the pill.** `chooseTargets` only ever writes to `active` accounts, so
      marking a departing Drive also stops new copies landing on it while it is being emptied. Before
      this, an upload that happened to pick that Drive would hand the evacuation fresh work to undo —
      it would still have finished, since each pass re-queues until the account is empty, but it could
      have been made to chase its own tail by a busy household. There is now a test that a `leaving`
      Drive is never chosen as a target.

      *Found while wiring it up, and fixed:* Screen 9's account summary read `N healthy · M need
      attention`, computed as "everything not active-and-under-90%". A `leaving` Drive would have landed
      in "need attention" while raising no item in the attention list below it — a count with nothing
      behind it, which is exactly what `DESIGN.md` §5 says an admin surface must not print. Departing
      Drives are now counted separately and named: `· 1 leaving`.

---

## Follow-up pass — 2026-07-27 (later)

No numbered task was available: 10 is the only unchecked box and the plan's own rule says to skip it. So
this pass verified the last change instead of trusting its record, which turned up a defect in it, and
then hit a new blocker created by the project's own progress.

- [x] **A defect in the port fallback I had just added.** `Number(process.env.API_PORT ?? process.env.PORT ?? 3000)`
      looks right and isn't: `??` only falls through on `null`/`undefined`, so **`API_PORT=` (empty) survives
      as `''`**, `Number('')` is `0`, and `listen(0)` binds a *random* ephemeral port — verified, it bound
      58533. The service starts, logs "listening on port 0", and fails its health check with nothing in the
      log to explain it: the exact silent failure the fallback was added to prevent. It matters because
      `config.ts` already treats empty as unset everywhere else (`optional()` is `value ? value : undefined`)
      and `.env.example` ships `GOOGLE_CLIENT_ID=` empty on purpose, so an empty `API_PORT=` is a plausible
      way to mean "use the default". Now resolved through `optional()` in a `resolvePort()` that also
      **refuses to boot** on anything unusable (non-integer, 0, negative, > 65535) rather than binding
      something arbitrary — failing loudly is the safe direction (`AGENTS.md` §12).

      **13 new tests** in `lib/config.test.ts` — the first test to touch `config` at all. It has to
      re-import the module per case (`vi.resetModules()`) *and* stub `process.loadEnvFile`, or the
      developer's own `.env` (`API_PORT=3000`) decides the outcome and the `PORT` cases pass or fail
      depending on whose machine ran them. Confirmed non-vacuous: the `PORT`-fallback case returns `10000`,
      which is only possible if both the stub and the env deletion worked.

- [x] **Two stale figures in `ARCHITECTURE.md` §9, from my own migration `0004`.** The locally-verified
      list still said "four files, four rows in `drizzle.__drizzle_migrations`". Re-checked live: **five
      files, five rows, twelve tables** (`0004` adds an enum value, so no table count moved), journal clean
      per `drizzle-kit check`. The env-parity claim ("18 each way, exact match") had also quietly become
      false, since `PORT` is now read and not declared — §9 now states that asymmetry and why it is
      deliberate, so a re-run reads as 19-vs-18 by design rather than as a regression.

- [ ] **⚠️ NEW BLOCKER, needs a Neon branch from the user: the suite can no longer run against the dev
      database.** Two **real** Google Drives are now linked to it. Twelve assertions across
      `storage.test.ts`, `accounts.test.ts` and `housekeeping.test.ts` started failing with chunk
      placements onto accounts no test created — because those three files assert on **pool-wide** state,
      which is a property of the code being correct: the allocator chooses from every active
      `google_accounts` row, as do the removal preflight and the rebuild scan. "An empty pool refuses"
      silently became an assertion about the household's real storage.

      `reapStrayTestFixtures` cannot fix this and must not try — it is scoped to the synthetic `test-`
      prefix precisely so it can never delete a household's real linked Drive. So: **`TEST_DATABASE_URL`**,
      a second Neon branch, consulted **only** when `NODE_ENV=test` (vitest sets it; `loadEnvFile` cannot
      overwrite it — verified), so it can live in `.env` permanently without ever repointing `pnpm dev` or a
      deployment. Plus `assertPoolIsolated()` in the three files, which **refuses with the remedy** instead
      of producing a dozen misleading failures, and names no Google address in the log (`AGENTS.md` §7).

      Suite now: **143 passing, 42 skipped** behind that guard, vs. 173 passing / 12 mystery failures
      before. Not a regression — 30 of those 42 were passing against a polluted pool and were not worth
      trusting. **Box unchecked: it closes when the user creates the branch** (three steps in
      `ARCHITECTURE.md` §9 "Running the tests"). Frontend unaffected: 94 across 8.

- [x] **Task 10's restore test — asked, authorised, and run. It passed.** Real Google, real destruction of
      a copy, real rebuild, byte-identical download, clean teardown. Recorded under task 10 above and in
      `ARCHITECTURE.md` §9. This closes the second of task 10's three "done when" clauses; the box stays
      unchecked only because the deployment steps and backing up `MASTER_ENCRYPTION_KEY` remain the user's.

      Also noted while cleaning up: **`TaskStop` on `pnpm start` kills the wrapper but not the `tsx`
      child** — the port stayed bound until the listening PID was killed directly. Worth knowing for
      golden rule §2 #2, since "I stopped the task" is not the same as "the port is free"; both were
      checked here.

      Docs updated in the same change: `ARCHITECTURE.md` §4 (the enum and why it is load-bearing) and §8
      (`DELETE /:id` is safe to repeat), `Screens.md` (both post-hoc state additions, together).

---

## 12 — The three structural gaps — 2026-07-28

Not from this plan's original queue. The user named three things missing across the whole product,
each of which is a *shape* problem rather than a feature gap, and all three are now closed.

- [x] **No settings surface anywhere, for anyone.** Every tunable was an environment variable or a
      constant in a source file — `REPLICA_COUNT`, `CHUNK_SIZE_BYTES`, `UPLOAD_EXPIRY_MS`,
      `DEFAULT_MEMBER_QUOTA_BYTES`, the Drive client's `MAX_ATTEMPTS`, the 10/60s sign-in rule — so the
      admin's only levers were per-member quota and four account actions.

      A `settings` table plus a typed registry (`services/settings.ts`) owning names, bounds, units and
      defaults; admin-only `GET`/`PATCH`/`DELETE /api/settings`; an admin Settings screen. Key/value
      rather than a column per setting, because what is tunable changes more often than a table shape
      should. Every default is the value the constant already held, and the constants stay exported as
      those defaults. Out-of-range **reads** fall back to the default rather than being clamped, and
      out-of-range **writes** are refused rather than clamped — so the number shown is always the number
      in force. Two knobs couldn't be read on demand and both were handled by inversion rather than by an
      exception: the Drive retry ceiling is pushed in from the entrypoint (importing `db` into the module
      that carries bearer tokens is what `ARCHITECTURE.md` §2 exists to prevent), and the sign-in limit is
      a function in Better Auth's `customRules` — that the library awaits one there was checked against
      the installed 1.6.25 source, not assumed.

      *One thing deliberately not offered:* `replicaCount` has a floor of 2. Reaching 1 from a text field
      would void §7's guarantee from an admin screen rather than from a code change, which is worse.

- [x] **Nothing was recoverable from a mistake.** Three separate holes, all closed.

      **Trash.** Delete was immediate and queued the Drive removal before the request answered. It now
      stamps `deleted_at` + `trashed_root_id` across the subtree and touches nothing on Drive; purge is a
      second, separate act, plus a scheduled `trash-purge` for anything past retention. Trashed bytes keep
      counting against the allowance — decided with the user — because they really are still on the pooled
      Drives, and releasing them would make a restore refusable for lack of room, which stops trash being a
      reliable undo. The Trash screen says so with the figure.

      **Replace.** A same-name upload had no answer, so "update this file" meant delete-then-upload — the
      destructive act first. It now returns a distinct `NAME_TAKEN` and the tray offers **Replace**, which
      puts the existing file in the trash. *Found while building it:* `reserveUpload` never checked sibling
      names at all, so a same-name upload was not in fact refused — it silently created two files with one
      name in one folder, which `ARCHITECTURE.md` §4 assumes cannot happen and which every later move,
      rename or restore into that folder would then refuse against. The check belonged there from the start.

      **Key rotation.** `MASTER_ENCRYPTION_KEY` had no rotation path and §9 said so without offering one.
      Now a keyring: one active key, retired keys still readable, `chunks.key_id` naming which opens each
      chunk (a label, never key material — §2 #6 untouched), and a resumable `key-rewrap` job. Nothing is
      unreadable at any point during a rotation. The cheap optimisation — a wrapped per-chunk key stored
      beside the data — is refused, because it would give up the property §6 claims.

      *Superseded 2026-08-01.* `chunks.key_id` and `key-rewrap` (the chunk-side half of this) were removed
      entirely: each member now gets their own data key at signup, used for the rest of their time in the
      household with no rotation at all (`ARCHITECTURE.md` §6 "Per-user data keys", decided with the user).
      What's described above as "a keyring" still exists and still rotates — but only for a pooled Drive's
      token and a member's own sealed data key, renamed `token-rewrap`. The paragraph is left as written for
      the history; see `ARCHITECTURE.md` §6 for the current design.

      **And the single point of failure is now stated.** §6 gains "The database is the other half of the
      key": the IV and HKDF salt live in `chunks`, so losing Neon loses every file *even with the key
      backed up*. The docs implied it everywhere and said it nowhere.

- [x] **Nobody could tell whether maintenance was running.** §9's "nothing breaks if the pinger is never
      set up" was true and was the problem: a pool that had silently stopped repairing itself and a healthy
      one looked identical, because health comes from `chunk_locations` and silence has no row there.

      `maintenance_runs` records every pass — opened *before* the work, so a task that hangs or is cut off
      leaves an unclosed row, which the success-only design cannot see. Three outcomes, not two: `partial`
      is a pass that finished and left work undone. `GET /api/maintenance` serves it; the Settings screen
      lists it; the Overview raises it **above every other attention item**, because the rest of that
      screen is computed from the data the maintenance is supposed to be correcting.

      Also built the job §9 flagged for itself during the restore test — "Nothing in the system verifies
      that a Drive file still exists". `integrity-scan` asks Google, and deletes a location row only on a
      positive 404, leaving `rebuild-scan` to repair the gap it exposes. A missing *last* copy is reported
      and left on the books: dropping that row would make the chunk unrecoverable **and** invisible.

      Housekeeping went from three tasks to six (`trash-purge`, `integrity-scan`, `key-rewrap` are new),
      queued cheapest-first so a sleeping instance loses the passes that cost least to redo.

      **Verified:** both projects typecheck, lint and build clean; `drizzle-kit check` clean over six
      migrations; frontend 179 tests passing across 10 files; backend's 58 pure-unit tests passing. Docs
      reconciled in the same change — `ARCHITECTURE.md` §3, §4, §6, §8, §9 and a new §11; `DESIGN.md` §4.4,
      new §4.6, §5, §6.3, §6.4; `Screens.md` gains Screens 17 and 18 and **overrules its own "no trash, no
      undo" decision** in the Before-you-start table; `.env.example` gains the two keyring variables
      (21 declared, still exactly one deliberate asymmetry).

- [ ] **⚠️ Still blocked on the same Neon branch as the note above.** The new database-backed tests —
      `settings.test.ts`, `maintenance.test.ts`, `integrity.test.ts`, and the seven trash cases added to
      `nodes.test.ts` — are written and cannot be run here: `TEST_DATABASE_URL` is unset, and
      `backend/src/db/index.ts` refuses rather than falling back to the household's real pool. They are
      unverified until the user creates the branch (three steps, `ARCHITECTURE.md` §9 "Running the tests").
      Everything not needing a database was run and passes.

---

## 13 — Eight gaps the user named — 2026-07-28

Not from this plan's original queue. The user named eight things missing across the product; **three of
them turned out to be already built** by task 12 (the trash with its retention setting, master-key
rotation, and the last-run/outcome half of the housekeeping report), which is recorded here rather than
quietly skipped, because "already done" is a result. The other five are new, plus the halves that were
missing from the three.

- [x] **The integrity scan now reads bytes back, not just filenames.** The existing `integrity-scan` asks
      Google whether a copy exists; a copy that is *present and unopenable* — truncated upload, flipped
      byte, a row whose nonce no longer matches its blob — reported as full redundancy everywhere, because
      nothing had ever decrypted a stored chunk outside a member's own download. Each pass now downloads a
      small sample and puts it through `openChunk` (the same function a download uses, so GCM's tag *and*
      the plaintext checksum both apply). `chunks.verified_at` (migration `0007`) is its cursor, nulls
      first; `settings.integrityDeepVerifyPerRun` bounds it (default 2, `0` switches it off) because it is
      the one task that spends real bandwidth.

      **The condition on it deleting anything is the part worth reviewing.** A copy that will not open is
      removed *only if another copy of the same chunk opened correctly in the same pass* — that is what
      makes it provable rather than a guess, since the good copy opened against this row's nonce, checksum
      and key. With no good copy, either the blob or the row could be at fault, so nothing is touched and
      the chunk is reported as damaged. Guessing would destroy the one of the two that might still be
      recoverable by hand.

- [x] **Metadata backup, with a restore procedure that is a command rather than a paragraph.**
      `ARCHITECTURE.md` §6 already said losing Neon loses every file *even with the key backed up*, and the
      entire strategy for it was a sentence telling a human to back the database up. Now: a sealed,
      versioned dump (`services/metadataBackup.ts`, `lib/backupCrypto.ts`) of the eight tables a vault
      cannot be rebuilt without, a `metadata-backup` housekeeping task, `GET /api/maintenance/backup` for
      the admin, and `pnpm db:restore-metadata <file>` — which refuses a non-empty database rather than
      merging into one, because a chunk map half from the backup and half from what is there cannot be
      untangled afterwards.

      **Two things need your eye.** (1) **This envelope carries its own IV**, which nothing else in the
      system does — it has to, since the file exists to be readable when the database is gone. That is not
      the shortcut you warned against: your point was about putting *each chunk's* IV in *its blob on
      Drive*, which would give up §6's "a leaked Drive token is a non-event" for every file permanently;
      this is one file, and the trade is stated where it is made. (2) **Pool copies are off by default**
      (`metadataBackupCopies`, 0–10). Above zero, master key + one Drive is enough to reconstruct
      everything, where today it is not — you chose download-by-default with pool copies opt-in, and
      `DESIGN.md` §8 records that decision with its reasoning.

      **What is deliberately not in a backup: credentials.** No `account` rows (password hashes), no
      sessions. A restore brings back files and not logins — `pnpm db:seed` for the admin, invite links for
      everyone else. A smaller thing to lose than the files, and it keeps this file from being a credential
      archive.

- [x] **Housekeeping health and manual runs.** The report existed (task 12); the ability to *act* on it did
      not. `POST /api/maintenance/run` queues one task or all of them, Settings grows a "Run now" per row
      and "Run everything now" on the card head, and the answer is honest about being a queue ("queued — it
      will run within a minute") rather than reporting a result that has not happened. The
      stale-maintenance attention banner on the Overview was already built and is unchanged.

- [x] **Trash with retention — already built, and the `0 = off` half deliberately not added.** Your item
      said "0 = off, preserving today's behaviour"; by the time it was asked, today's behaviour *is* the
      trash (task 12, 2026-07-28). Offering zero would let an admin re-open the only mis-click protection
      in the product from a text field — the same shape `replicaCount`'s floor refuses, for the same
      reason. Asked and answered: the range stays 1–365 (`DESIGN.md` §8).

- [x] **Master-key rotation — already built.** `chunks.key_id` (your `key_version`), old+new keys via
      `MASTER_ENCRYPTION_KEY` + `MASTER_ENCRYPTION_KEYS_RETIRED`, and the resumable `key-rewrap` job, all
      shipped with task 12 and documented in `ARCHITECTURE.md` §6 "Rotating the master key". Nothing was
      touched here, which also means **no new encryption design needed your sign-off** (`AGENTS.md` §10) —
      the one new sealing layer in this pass is the backup envelope above, and its trade is the question
      you were asked before it was built.

      *Superseded 2026-08-01*: `chunks.key_id` and the chunk-side half of `key-rewrap` were removed when
      file encryption moved to one data key per member, generated once at signup and never rotated
      (`ARCHITECTURE.md` §6 "Per-user data keys"). The keyring described here still rotates the two secrets
      it now protects — a pooled Drive's token and a member's own sealed data key — under the renamed
      `token-rewrap` task.

- [x] **Per-Drive reserve headroom.** `settings.driveReserveBytes`, absolute bytes rather than a percentage
      because a percentage of a 15 GiB Drive and of a 2 TiB Drive mean wildly different things and what an
      owner means is "leave me a couple of gigs". Read through one shared expression (`usableFreeBytes`) by
      **both** the allocator and the account-removal preflight — they have to agree, or a removal is
      approved against room the allocator then refuses to use and the evacuation stalls with the Drive
      already marked `leaving`. Default 0, so no existing pool shrinks by being upgraded; the refusal it
      can cause names it, because otherwise it is unexplainable from a Drive that visibly has gigabytes
      left.

- [x] **Invite links instead of spoken temporary passwords.** Single-use, HMAC-signed from
      `BETTER_AUTH_SECRET` under its own purpose label (`lib/inviteToken.ts`), hashed nonce in
      `users.invite_token_hash` (migration `0007`) so a database row alone cannot be turned into a working
      link, 7-day expiry, revoked by issuing a new one. `GET`/`POST /api/invites/:token` need no session
      because the person using them cannot have one; every failure is **one identical sentence**, so an
      endpoint with no session cannot be used to find out who is in the household. Frontend:
      `pages/AcceptInvite.tsx` at `/invite/:token`, and `InviteLinkReveal` replacing `TempPasswordReveal`.

      **Two things worth your eye.** (1) **No password crosses the API in either direction any more.**
      Creating a member still generates one, but nobody is ever shown it — it exists so the account has no
      usable password until the link is accepted. (2) Setting a password with no session and no current
      password needed the path Better Auth's own `/reset-password` takes (`context.password.hash` +
      `internalAdapter.updatePassword`), **verified against the installed 1.6.25 source** rather than
      assumed — including that the method is `deleteUserSessions(userId)` and not `deleteSessions`, which
      takes tokens and would have silently done nothing.

- [x] **Automated restore drill.** §9 step 9 as one button (`services/restoreDrill.ts`, its own pg-boss
      queue, `POST /api/maintenance/restore-drill`): store a 64 KiB file of its own making → assert copies
      on N different Drives → **destroy one at Google for real** → assert Google reports it gone → rebuild
      → assert a *new* Drive file on a Drive that did not have it → read back and byte-compare → purge and
      assert every copy is gone. Records itself in `maintenance_runs` under `restore-drill`, so the result
      outlives the request and an interrupted drill leaves the same unclosed-row signal a scheduled task
      would. Refused up front when one is running or the pool cannot pass it. It **reports** a failed step
      rather than throwing — a pool with nowhere to rebuild a copy is the drill working, not the drill
      breaking — and its own file is purged in a `finally` whatever happened.

**Verified here:** both projects `typecheck`, `lint` and `build` clean; `drizzle-kit check` clean over
eight migrations; frontend **179 tests passing across 10 files**; backend **76 pure-unit tests passing
across 8 files** (up from 58 — the 18 new ones cover the backup envelope and the invite token, and both
were run). Env parity re-checked in both directions: 22 read, 21 declared, `PORT` the one deliberate
asymmetry — **this pass added no environment variables at all**, which is the settings surface doing its
job.

- [ ] **⚠️ Still blocked on the same Neon branch, now covering more.** The database-backed tests cannot run
      here (`TEST_DATABASE_URL` unset, and `db/index.ts` refuses to fall back to the household's real
      pool). That now includes the new `invites.test.ts`, `metadataBackup.test.ts`, `restoreDrill.test.ts`,
      the six deep-verify cases added to `integrity.test.ts`, the four reserve-headroom cases added to
      `storage.test.ts`, and the rewritten invite-handover cases in `members.test.ts`. **Migration `0007`
      has also not been applied anywhere** — it is additive and nullable throughout, so `pnpm db:migrate`
      is all it needs. Three steps to unblock, `ARCHITECTURE.md` §9 "Running the tests".

- [ ] **⚠️ Worth doing once deployed, and only you can:** run the restore drill against the real pool (it
      destroys a copy of its own test file at Google, so it is your call as the previous restore test was),
      and download the recovery file to keep beside `MASTER_ENCRYPTION_KEY`.
