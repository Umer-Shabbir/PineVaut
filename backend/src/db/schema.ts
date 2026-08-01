// Drizzle schema — the metadata index / source of truth (ARCHITECTURE.md §4):
// users, google_accounts, nodes, chunks, chunk_locations, jobs. Column names are snake_case
// (AGENTS.md §7). Better Auth owns its own user/session/account/verification tables
// (ARCHITECTURE.md §5) — hand-written below to match the exact field set of the installed
// better-auth@1.6.25 core schema + admin plugin (verified against
// node_modules/@better-auth/core/src/db/get-tables.ts and
// node_modules/better-auth/dist/plugins/admin/schema.mjs — not guessed, AGENTS.md §11).
// pg-boss owns the real queue in its own schema in the same Postgres database; `jobs` here is
// an app-level mirror for UI progress display only (ARCHITECTURE.md §2, §4).
//
// Deviation from ARCHITECTURE.md §4's literal "(uuid, pk)" notation: tables whose primary key
// is handed out by better-auth (user/session/account/verification, and our own `users`, which
// is keyed 1:1 to `user`) use a `text` id, because better-auth generates its own string ids at
// insert time rather than relying on a Postgres default. All other domain tables use `uuid`
// with `defaultRandom()` exactly as ARCHITECTURE.md describes.
import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

// ── Better Auth core tables (ARCHITECTURE.md §5) ────────────────────────────
// Field names (JS keys) match better-auth's expected camelCase field names exactly; DB column
// names are snake_case per our convention. Passed to drizzleAdapter as { user, session, account,
// verification } in backend/src/auth/index.ts.

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  // Added by the `admin` plugin (ARCHITECTURE.md §5) — role drives our own authorization too,
  // mirrored onto `users.role` below as the source of truth for our own route handlers.
  role: text('role'),
  banned: boolean('banned').default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires', { withTimezone: true }),
});

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  // Added by the `admin` plugin.
  impersonatedBy: text('impersonated_by'),
});

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
);

// ── App-domain tables (ARCHITECTURE.md §4) ──────────────────────────────────

export const userRoleEnum = pgEnum('user_role', ['admin', 'member']);
// `leaving` was added when Screen 10 gained a fourth pill (migration 0004): a Drive whose removal has
// been started and whose copies are still being re-replicated elsewhere (ARCHITECTURE.md §7 "departure").
// It carries weight beyond the label — the allocator only ever writes to `active` accounts, so a Drive on
// its way out stops being handed new copies the moment it is marked, instead of being given more work to
// evacuate while it is being emptied.
export const accountStatusEnum = pgEnum('account_status', ['active', 'revoked', 'error', 'leaving']);
export const nodeTypeEnum = pgEnum('node_type', ['file', 'folder']);
export const nodeStateEnum = pgEnum('node_state', ['pending', 'ready', 'error']);
export const jobStatusEnum = pgEnum('job_status', ['queued', 'active', 'completed', 'failed']);
export const activityActionEnum = pgEnum('activity_action', ['upload', 'delete']);
export const activityStatusEnum = pgEnum('activity_status', ['done', 'failed']);
// How a maintenance pass ended (ARCHITECTURE.md §8 "Scheduled housekeeping"). Three outcomes, not two:
// `partial` is a pass that ran to completion and still left work undone — a rebuild that found no room,
// an integrity scan that couldn't reach a Drive. Reporting that as `ok` is how a pool stops repairing
// itself while the Overview keeps saying it is healthy.
export const maintenanceOutcomeEnum = pgEnum('maintenance_outcome', ['ok', 'partial', 'failed']);

// Extends Better Auth's `user` (1:1, same id) with app-domain fields only — identity fields
// (name/email) stay on `user` (ARCHITECTURE.md §4's closing note).
export const users = pgTable('users', {
  id: text('id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  role: userRoleEnum('role').notNull(),
  quotaBytes: bigint('quota_bytes', { mode: 'number' }).notNull(),
  // Set whenever somebody other than this person chose their password — when an admin creates them,
  // and when an admin resets it (Screens.md Screen 13 part two, Screen 14). Cleared only by them
  // choosing their own (Screen 3). While it is set, the session can reach nothing but that screen and
  // the endpoint behind it (src/auth/middleware.ts).
  //
  // Defaults to false so applying this migration doesn't lock out anyone who already has an account:
  // an existing row reads as "already chosen", which for everyone who signed themselves up is true.
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  /**
   * **The outstanding invite for this member** (migration `0007`, ARCHITECTURE.md §5 "Invite links").
   *
   * `invite_token_hash` is the SHA-256 of the random nonce inside the signed link — not the link, and
   * not anything from which a working link can be built, so a leaked database row does not let anyone
   * set somebody's password. The signature key stays derived from `BETTER_AUTH_SECRET`
   * (src/lib/inviteToken.ts), so both halves have to be present for a link to work.
   *
   * These two columns are what make the link **single-use and revocable**: accepting it clears them,
   * so a second attempt with the same link finds nothing to match; issuing a new one overwrites them,
   * so the previous link stops working the moment the admin re-issues. Both nullable with no default —
   * a member with no invite outstanding (everyone who has already chosen a password) reads as null.
   */
  inviteTokenHash: text('invite_token_hash'),
  inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
  /**
   * **This member cannot sign in, and their files are kept** (migration `0011`, ARCHITECTURE.md §5
   * "Suspending a member", DESIGN.md §4.12).
   *
   * Deliberately **our own concept, enforced in `requireSession`**, rather than Better Auth's admin-plugin
   * `banned` column and its `ban-user` endpoint. ARCHITECTURE.md §5 closes that whole HTTP surface with a
   * `404` after an audit, and re-opening a piece of it would undo it; the plugin's gate also runs off
   * better-auth's own `user` table while every authorization decision in this app reads `users`, which is
   * the desynchronisation §5 already records as a route to a worse endpoint. One gate, one column, one
   * table.
   *
   * Distinct from removal (§3 "Removing a member") in the one way that matters: **nothing is destroyed.**
   * A suspension is reversible by clearing this column, which is what makes it the proportionate answer to
   * a lost laptop or a member who has stopped using the vault — where removal is the answer to somebody
   * leaving the household, and takes their tree with them.
   */
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  /**
   * **This member may browse and download, and may not add or destroy anything** (migration `0011`,
   * DESIGN.md §4.12).
   *
   * The line is drawn at *bytes*, not at every write: uploading, copying, deleting, purging and emptying
   * the trash are refused; renaming, moving, starring and organising spaces are not. That is the useful
   * reading of "read-only" for this product — the acts it blocks are the ones that change what the pool is
   * holding, and the ones it allows cannot cost anybody a file. Stated outright because a half-defined
   * read-only mode is worse than none: a member who can still delete is not read-only.
   */
  readOnlyAt: timestamp('read_only_at', { withTimezone: true }),
  /**
   * **The largest single file this member may upload** (migration `0011`, DESIGN.md §4.12). NULL means no
   * limit, which is what every member had before this column existed.
   *
   * Separate from `quota_bytes` because it answers a different question. A quota is a total and is checked
   * against everything they hold; this is a per-file ceiling, and it exists because one 200 GB file can
   * fill a household's pool in a way a hundred ordinary ones cannot — and because a piece that large is
   * split into thousands of chunks on a process with 512 MB (ARCHITECTURE.md §9).
   */
  maxUploadBytes: bigint('max_upload_bytes', { mode: 'number' }),
  /**
   * **Where this member starts being warned, short of being refused** (migration `0011`, DESIGN.md §4.12).
   * NULL means the allowance bar's own 85% is the only signal, which is the behaviour that predates this.
   *
   * The quota was binary — allowed or refused — and the refusal arrives at the worst possible moment, in
   * the middle of the upload somebody was trying to finish. A soft threshold is the admin saying "tell
   * them before that". It is **advisory only**: nothing is ever refused because of it, which is what keeps
   * it distinct from `quota_bytes` rather than a second, quieter version of it.
   */
  softQuotaBytes: bigint('soft_quota_bytes', { mode: 'number' }),
  /**
   * **This member's own file-encryption key, sealed under the master key** (ARCHITECTURE.md §6 "Per-user
   * data keys"). Generated once at signup (`src/auth/index.ts` `databaseHooks.user.create.after`) and never
   * regenerated: every chunk this member's files are ever split into derives its key from this one via
   * HKDF (`src/lib/chunkCrypto.ts`), so losing it makes their whole tree undecryptable, permanently — the
   * same trade `MASTER_ENCRYPTION_KEY` itself makes, scoped to one person instead of the household.
   *
   * Sealed with `sealSecret` (`src/lib/crypto.ts`), the same primitive that protects a pooled Drive's OAuth
   * tokens, rather than stored in the clear: a raw database leak alone must not be a leak of file contents
   * too. The server still unseals it on every upload and download with no user secret involved — it is
   * software-managed key separation, not access control — but it means one member's key and one member's
   * ciphertext are not sitting in the same row in the same form, and removing a member for good
   * (`src/services/members.ts`) can destroy this column without a special case for "and also forget how to
   * decrypt them," which was already true of every other secret in this table.
   */
  dataKeySealed: text('data_key_sealed').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// Each linked Drive contributing storage to the pool. Rows are written by the admin-only OAuth
// linking flow (src/services/accountLinks.ts, ARCHITECTURE.md §5); the token columns hold
// AES-256-GCM ciphertext sealed with the key from the environment, never plaintext
// (src/lib/crypto.ts, AGENTS.md §2 #3, #6).
//
// `google_email` is unique: one Google Drive can only be one member of the pool. Two rows for the
// same Drive would double-count its capacity and let the allocator write both "copies" of a chunk
// to the same physical account, quietly destroying the redundancy guarantee (ARCHITECTURE.md §7).
export const googleAccounts = pgTable(
  'google_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    googleEmail: text('google_email').notNull(),
    refreshTokenEncrypted: text('refresh_token_encrypted').notNull(),
    accessTokenEncrypted: text('access_token_encrypted'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    totalBytes: bigint('total_bytes', { mode: 'number' }).notNull(),
    usedBytes: bigint('used_bytes', { mode: 'number' }).notNull().default(0),
    status: accountStatusEnum('status').notNull().default('active'),
    /**
     * **Stop writing to this Drive without emptying it** (migration `0011`, ARCHITECTURE.md §7 "pausing",
     * DESIGN.md §4.12). NULL is the ordinary state.
     *
     * A **column rather than a fifth `status` value**, and the reason is that the two are about different
     * things. `status` is the state of the *grant* — `token-check` moves it between `active` and `revoked`
     * on what Google answers (src/services/accountLinks.ts), and `leaving` is a departure in progress. A
     * pause is a decision an admin made, and it has to survive a grant lapsing and coming back: as an enum
     * value it would be overwritten by the very next `token-check` pass, which is a pause that quietly
     * un-pauses itself.
     *
     * It is load-bearing rather than a label, in exactly the way `leaving` is: the allocator's candidate
     * filter is `status = 'active' AND paused_at IS NULL` (`chooseTargets`, src/services/storage.ts), so
     * marking a Drive is what stops new copies landing on it. Everything that *reads* still reads —
     * downloads, the rebuild's source copy, an evacuation reading through it — because a paused Drive is
     * still holding the household's files and refusing to read them would be data loss dressed as a
     * setting.
     */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    /**
     * **Headroom for this Drive specifically** (migration `0011`, ARCHITECTURE.md §11). NULL means "use the
     * household setting", `settings.driveReserveBytes`.
     *
     * That setting applies one number to every Drive, which is the wrong shape for the thing it protects:
     * the reserve exists so a member's *own* Google account keeps room to work (see `driveReserveBytes` in
     * src/services/settings.ts), and a 15 GiB Drive somebody lives out of and a 2 TiB Drive bought for this
     * do not want the same answer. Nullable rather than defaulted to the household number, for the same
     * reason `settings` stores only what has moved off default: an override that has never been set must
     * follow the household as the household changes, not freeze whatever it happened to be.
     */
    reserveBytes: bigint('reserve_bytes', { mode: 'number' }),
    /**
     * **When the grant this row currently holds was obtained** (migration `0011`, ARCHITECTURE.md §9's
     * consent-screen heuristic).
     *
     * Not `linked_at`: a renewal replaces the tokens and starts a new grant while the Drive's membership of
     * the pool is unbroken (`completeAccountRenewal`). The distinction is the whole point of the column —
     * paired with {@link grantLapsedAt} it is what lets the app notice the signature of an OAuth consent
     * screen left in *Testing* publishing status, which expires every refresh token after seven days and
     * which ARCHITECTURE.md §9 says "nothing in the app can detect or compensate for". The app still cannot
     * read that setting. It can see grants dying a week after they were granted, repeatedly, which is the
     * only evidence it will ever get.
     *
     * Backfilled from `linked_at`, which for a Drive that has never been renewed is exactly true.
     */
    grantStartedAt: timestamp('grant_started_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * **When this grant was last found to have stopped working**, or NULL if it hasn't (migration `0011`).
     * Written by `token-check` at the moment it marks a Drive `revoked`, and cleared by a renewal.
     *
     * Only the *first* observation of a lapse is recorded, not every pass that re-observes it: the heuristic
     * above measures the gap between a grant starting and dying, and overwriting this on every ping would
     * turn a 7-day gap into however long the admin took to notice.
     */
    grantLapsedAt: timestamp('grant_lapsed_at', { withTimezone: true }),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * **This Drive's planned end of life** (migration `0012`, ARCHITECTURE.md §7 "Drive lifecycle").
     * NULL — the default — means this Drive has none set and behaves exactly as it always has.
     *
     * A date the admin sets when a Drive is known to be going away on a schedule — a rental ending, a
     * family member's account closing, hardware being retired — rather than a surprise removal. It is a
     * plan, not a control: nothing about placement or access changes because this is set, right up until
     * `driveEolLeadDays` before it, which is when housekeeping starts the same evacuation
     * {@link finalizeAccountRemoval} already runs for a manual removal (`src/services/accounts.ts`).
     *
     * Deliberately just a date, not a second `status` value or a boolean — `pausedAt` and `status` are
     * both already independent facts about a Drive (comments above), and an EOL date is a third one:
     * a Drive can be paused *and* have an EOL date *and* be actively evacuating, all at once, and each
     * needs to be sayable without the others being inferred from it.
     */
    eolAt: timestamp('eol_at', { withTimezone: true }),
  },
  (t) => [
    index('google_accounts_owner_idx').on(t.ownerUserId),
    uniqueIndex('google_accounts_email_idx').on(t.googleEmail),
  ],
);

// A member's named subdivision of their own allowance (DESIGN.md §3 "Space"). The admin sets the
// member's total (`users.quota_bytes`); the member decides how to split it. Spaces are purely a
// member-facing organising device — they say nothing about which physical Drive holds anything,
// so they don't leak the pool into the member's mental model (DESIGN.md §5).
//
// `allowance_bytes` is nullable on purpose: NULL means "no sub-limit — bounded only by my overall
// allowance", which is the behaviour every member had before spaces existed and stays the default
// for the space each member starts with. A number caps that space specifically. The invariant
// enforced in src/services/spaces.ts is that the *capped* spaces never sum past the user's quota;
// an uncapped space is always bounded by the quota check that runs alongside it.
//
// Name uniqueness per owner is a service-level check (src/services/spaces.ts) rather than a DB
// constraint, for consistency with `nodes` below — both compare case-insensitively, which a plain
// unique index wouldn't do.
export const spaces = pgTable(
  'spaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    allowanceBytes: bigint('allowance_bytes', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('spaces_owner_idx').on(t.ownerUserId)],
);

// The virtual file tree (files and folders). Uniqueness of sibling names is enforced in the
// service layer, not a DB constraint — a DB unique index can't treat NULL `parent_id` (root
// level) as a single group the way we need (Postgres unique indexes treat every NULL as
// distinct), so the collision check lives in src/services/nodes.ts instead.
//
// `space_id` is NOT NULL: every node lives in exactly one space, and `parent_id IS NULL` now
// means "at the root of that space" rather than "at the root of the whole tree". `ON DELETE
// RESTRICT` is what makes "a space must be empty before it can be deleted" a database-level
// guarantee rather than a check that could be raced.
export const nodes = pgTable(
  'nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    parentId: uuid('parent_id').references((): AnyPgColumn => nodes.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'restrict' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    type: nodeTypeEnum('type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    mimeType: text('mime_type'),
    state: nodeStateEnum('state').notNull().default('ready'),
    /**
     * **Trash** (migration `0006`, DESIGN.md §4.6). Non-null means the member deleted this and it is
     * recoverable until the retention window expires or they empty the trash. Everything that lists,
     * moves, renames or uploads into the tree filters on `IS NULL`; only the trash view does not.
     *
     * Deleting used to be immediate and irreversible (ARCHITECTURE.md §3 "Delete"), which made every
     * mis-click in this product permanent. The copies on Drive are *not* released when this is set —
     * that only happens on purge — which is exactly what makes a restore free rather than something
     * that has to re-upload anything.
     */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    /**
     * Which trashed item this node came down with — itself, for the node the member actually deleted,
     * and that same id for every descendant that went with it.
     *
     * A folder's descendants have to be marked too, or a query that filters `deleted_at IS NULL` would
     * still list the children of a trashed folder as though they were live. Recording the *root* is
     * what lets the trash view show one entry per delete instead of one per file, and lets restore put
     * the whole subtree back in one act, exactly as it went in.
     */
    trashedRootId: uuid('trashed_root_id'),
    /**
     * **The previous contents of this file, kept as a version** (migration `0008`, DESIGN.md §4.7
     * "Versions", ARCHITECTURE.md §3 "Replace").
     *
     * Non-null means this row is not a file in the member's tree at all — it is a superseded copy of
     * the file it points at, reachable only from that file's version list. `version_of_id` names the
     * **current** row, so the newest content always keeps the id the rest of the tree refers to: a
     * download link, a breadcrumb or an `activity_log` entry taken before a replace still resolves to
     * the file the member thinks of as that file.
     *
     * A version is a whole ordinary node row, deliberately, rather than a new table. Its chunks, its
     * `chunk_locations`, its purge path, the integrity scan and the metadata backup all work on it
     * unchanged, because there is nothing new for them to know about — which is the same argument
     * `trashed_root_id` makes for the trash one paragraph up.
     *
     * `ON DELETE CASCADE` against its own table is what keeps versions from outliving the file they
     * belong to: purging a file drops its versions in the same statement, and `purgeNode` collects
     * their stored locations first so the Drive copies are still found (`src/services/nodes.ts`).
     *
     * Versions **count against the member's allowance**, for exactly the reason trashed files do: the
     * bytes really are on the pooled Drives. How many are kept is `settings.fileVersionsKept`; the
     * oldest beyond that is purged when a new one is made.
     */
    versionOfId: uuid('version_of_id').references((): AnyPgColumn => nodes.id, { onDelete: 'cascade' }),
    /**
     * **When the member starred this** (migration `0008`, DESIGN.md §4.8 "Lenses"). Null means not
     * starred. A timestamp rather than a boolean so the Starred lens can order by when it was starred
     * without a second column, which is the order somebody who stars things actually wants.
     */
    starredAt: timestamp('starred_at', { withTimezone: true }),
    /**
     * **This node's chunks are still sealed under a previous owner's data key** (migration `0014`,
     * ARCHITECTURE.md §6 "Per-user data keys", `src/services/members.ts` `transferMemberTree`).
     *
     * `transferMemberTree` flips `owner_user_id` to the recipient immediately — the roster and the
     * quota have to agree with reality the moment the admin is told the transfer happened — but the
     * bytes on Drive cannot follow instantly: each chunk is a full download, decrypt, re-encrypt and
     * re-upload per copy, which is queue work (golden rule §2 #7), not something an HTTP handler does
     * inline. Until the queued `member-tree-rekey` job (`src/jobs/memberTreeRekey.ts`) reaches a node,
     * its chunks are still sealed with **this column's** key, not the new owner's — the recipient's own
     * `openChunk` calls would fail the GCM tag otherwise, which is the exact bug this column exists to
     * prevent from shipping unnoticed.
     *
     * Cleared to `null` the moment a node's chunks are confirmed re-keyed, and that clearing **is** the
     * job's resume cursor: there is no separate progress table, the same way `chunks.verified_at` is its
     * own cursor for the integrity scan. `SET NULL` on the referenced user's removal rather than
     * `CASCADE`: the *file* survives its old owner leaving (it now belongs to whoever it was
     * transferred to) even if the job somehow never got to it, though in practice the transfer and the
     * rekey are expected to both finish long before a removal follows.
     */
    pendingRekeyFromUserId: text('pending_rekey_from_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('nodes_owner_space_parent_idx').on(t.ownerUserId, t.spaceId, t.parentId),
    index('nodes_parent_idx').on(t.parentId),
    // The trash view and the retention sweep both ask "what has this owner got in the trash, oldest
    // first". Without this each is a scan of the whole tree to find the few rows that aren't live.
    index('nodes_trashed_idx').on(t.ownerUserId, t.deletedAt),
    // A file's version list, and the cascade that drops them with it. Both ask for "rows pointing at
    // this one", which without an index is the whole tree read to find the two or three that do.
    index('nodes_version_of_idx').on(t.versionOfId),
    // The Starred lens. Partial rather than plain: almost nothing is starred, so indexing the nulls
    // would be indexing the entire tree to find a handful of rows.
    index('nodes_starred_idx').on(t.ownerUserId, t.starredAt).where(sql`${t.starredAt} is not null`),
    // The re-key job's own cursor — "nodes still on a previous owner's key", partial because almost every
    // node has this null (no transfer in progress), same reasoning as the Starred index above.
    index('nodes_pending_rekey_idx').on(t.pendingRekeyFromUserId).where(sql`${t.pendingRekeyFromUserId} is not null`),
  ],
);

// File content split into fixed-size, individually encrypted chunks (ARCHITECTURE.md §4, §6).
// Written by the upload job (src/jobs/uploadProcessor.ts).
//   `size_bytes` is the *plaintext* length of the chunk, so summing them gives the file size.
//   `nonce`      is the base64 AES-256-GCM IV; the key is never stored, it is re-derived per request
//                from the owning member's own key and this row's id (src/lib/chunkCrypto.ts,
//                `users.data_key_sealed`, AGENTS.md §2 #6).
//   `checksum`   is the SHA-256 of the plaintext chunk, hex — an integrity check independent of
//                GCM's own auth tag, which travels with the ciphertext on Drive.
export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),
    index: integer('index').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    nonce: text('nonce').notNull(),
    checksum: text('checksum').notNull(),
    /**
     * **When this chunk's bytes were last read back and proved intact** (migration `0007`,
     * ARCHITECTURE.md §8 `integrity-scan` "deep verify").
     *
     * The presence half of the integrity scan only asks Google whether a file *exists*, and uses
     * `chunk_locations.created_at` as its rotation cursor. Existence is not integrity: a copy can be
     * present and unreadable — a truncated upload, a byte flipped in transit, or a row whose nonce no
     * longer matches its blob — and every figure in the product would still report that file as healthy,
     * because nothing had ever decrypted it.
     *
     * So a small sample per pass is downloaded, decrypted and checked against `checksum`. This column
     * is that sample's cursor: nulls first (never verified), then oldest first, so a pool works through
     * itself without a cursor table. Nullable with no default — every chunk stored before this existed
     * reads as "never deep-verified", which is exactly true.
     */
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('chunks_node_index_idx').on(t.nodeId, t.index),
    // The deep verify asks for "least recently verified first" on every pass. Without it, finding a
    // handful of rows means reading the whole table.
    index('chunks_verified_idx').on(t.verifiedAt),
  ],
);

// Which physical account holds each copy of a chunk — pooling + redundancy (ARCHITECTURE.md
// §4, §7). `remote_path` holds the **Google Drive file id**, not a slash-separated path: the Drive
// API addresses objects by opaque id and a path can't be resolved back to one without a search per
// lookup. Documented as a deviation from ARCHITECTURE.md §4's "path within that Drive".
export const chunkLocations = pgTable(
  'chunk_locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chunkId: uuid('chunk_id')
      .notNull()
      .references(() => chunks.id, { onDelete: 'cascade' }),
    googleAccountId: uuid('google_account_id')
      .notNull()
      .references(() => googleAccounts.id, { onDelete: 'restrict' }),
    remotePath: text('remote_path').notNull(),
    /**
     * **How long writing this one copy to Google took, in milliseconds** (migration `0011`, the storage
     * report in ARCHITECTURE.md §8). Nullable: every copy written before this column existed reads as
     * unmeasured, which is exactly true.
     *
     * Recorded here rather than accumulated into a counter somewhere because a location row *is* one
     * placement, so the average over any window, per Drive or pool-wide, is an ordinary aggregate over rows
     * that already have to exist. A counter would need a second table, would answer only one window, and
     * would drift the first time a copy was written by a path that forgot to increment it.
     */
    placedMs: integer('placed_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('chunk_locations_chunk_idx').on(t.chunkId),
    /**
     * **The redundancy guarantee, as a database constraint** (added migration `0005`).
     *
     * ARCHITECTURE.md §7 promises each chunk sits on `REPLICA_COUNT` *different* accounts. Until this
     * index existed that was enforced only by a read-then-write in `addChunkCopy`
     * (`src/services/storage.ts`): it reads the current holders, asks `chooseTargets` for an account
     * that isn't one of them, uploads to Drive, and only then inserts the row. The window between the
     * read and the insert is **the duration of an 8 MiB Drive upload** — seconds — and two callers can
     * legitimately be inside it at once, because the evacuation queue and the housekeeping queue have
     * separate pollers (`src/jobs/queue.ts`). Both then deterministically pick the same target, since
     * `chooseTargets` orders by free space, and both insert.
     *
     * The result is the worst kind of failure: a chunk with two location rows that name **one physical
     * Drive**. It looks healthy to every count, so nothing repairs it, and losing that one account
     * loses the file. A unique index turns that race into a failed INSERT for the loser, which pg-boss
     * retries — the only cost being one surplus blob on Drive, exactly the trade `relocateCopy`
     * already documents preferring.
     *
     * It also closes the second route to the same state: a Drive that ends up with two
     * `google_accounts` rows (see the address-casing note on `googleAccounts.googleEmail`) is two ids
     * to `chooseTargets` and one disk in reality.
     *
     * *If this index fails to create, do not delete rows to force it through.* A duplicate means a
     * chunk really is single-homed while being reported as safe, and the copies need re-replicating
     * onto a genuinely different account first.
     */
    uniqueIndex('chunk_locations_chunk_account_idx').on(t.chunkId, t.googleAccountId),
    /**
     * Every pool-wide query filters on this column and none could use an index for it: the evacuation
     * preflight and its batches, `measureAccountLoad`, and the credit-back on delete. On a free-tier
     * database each of those was a sequential scan of the whole table.
     */
    index('chunk_locations_account_idx').on(t.googleAccountId),
  ],
);

// Optional mirror of pg-boss queue state for the UI progress view (ActivityPanel/UploadTray on
// Screens.md Screen 8) — pg-boss itself owns the real queue in its own schema.
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    /**
     * **Whose job this is** (migration `0010`, ARCHITECTURE.md §3 "Write").
     *
     * Until this column existed, `src/services/jobs.ts` scoped `/api/jobs` to the session by joining
     * through `node_id` — its own comment said "`jobs` has no direct owner column, so scoping to the
     * current user goes through the node it belongs to". That worked only while every job had a node,
     * and a **failed upload no longer leaves one**: nothing about a file that was never stored is kept
     * (ARCHITECTURE.md §3). Without an owner here, the row that says *why* it failed would be
     * unauthorizable and therefore unreadable — and this product has no email, so the tray is the only
     * place anybody ever finds out (§8 `reservation-sweep`).
     *
     * Nullable because rows written before the column existed whose node had already gone cannot be
     * attributed to anyone; the migration backfills every one that still has a node. `CASCADE` rather
     * than `SET NULL`: a job is meaningless without the member, and removing a member already destroys
     * everything they own (§3 "Removing a member").
     */
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id').references(() => nodes.id, { onDelete: 'set null' }),
    /**
     * **What this job is about, for a job that is about no node** (migration `0011`, the admin jobs view in
     * ARCHITECTURE.md §8, DESIGN.md §4.12).
     *
     * Two kinds of work reach the queue with nothing in the file tree to point at: emptying a departing
     * Drive and evening out the pool. Both are consequential, both can fail hours after an admin started
     * them, and until this column neither wrote a `jobs` row at all — so a failed evacuation had no
     * interface anywhere beyond the Drive still showing a `leaving` pill, which is the shape of silent
     * failure ARCHITECTURE.md §8 spent a whole section closing for maintenance.
     *
     * It holds a **label an admin already sees**: a pooled Drive's address, or "the pool". Deliberately
     * **never set for an upload or a copy**, because those are about a member's file and the admin's
     * pool-wide view of the queue must not reveal what a member has stored (Screens.md Screen 14 — "not
     * their names, not their types, not a count"). The member's own tray gets the name by joining `nodes`,
     * which is scoped to them.
     */
    subject: text('subject'),
    status: jobStatusEnum('status').notNull().default('queued'),
    progress: integer('progress'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('jobs_node_idx').on(t.nodeId),
    // What `/api/jobs` now filters and orders by, every few seconds while a tray is open.
    index('jobs_user_idx').on(t.userId, t.updatedAt),
  ],
);

// Not in ARCHITECTURE.md's original §4 — added to serve the admin's per-member history on the
// One member page (Screens.md Screen 14, `MemberActivityEntry` in
// frontend/src/types/members.ts), which needs upload *and* delete events with no file name/type
// (that page must never reveal what a member has stored). `jobs` above is a different, narrower
// concern (real-time in-progress job status for the uploading user's own Activity panel) and
// doesn't cover deletes or survive past a job's lifetime, so it can't serve this screen.
// Documented here and in ARCHITECTURE.md §4 per AGENTS.md §8 (update docs in the same change).
export const activityLog = pgTable(
  'activity_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id').references(() => nodes.id, { onDelete: 'set null' }),
    action: activityActionEnum('action').notNull(),
    status: activityStatusEnum('status').notNull(),
    error: text('error'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('activity_log_user_idx').on(t.userId, t.occurredAt)],
);

/**
 * **Operator-tunable settings** (migration `0006`, ARCHITECTURE.md §11, DESIGN.md §4.6).
 *
 * Every knob in this system used to be an environment variable or a constant in a source file, so the
 * admin's only levers were per-member quota and the four account actions. Changing the replica count,
 * the chunk size, how long an abandoned upload holds a quota, or how hard a sign-in can be guessed at
 * meant editing code and redeploying.
 *
 * Deliberately **not** a column per setting: the shape of what is tunable changes far more often than
 * the shape of a table should, and a migration per knob is how a settings surface stops growing. The
 * registry in `src/services/settings.ts` owns the names, types, bounds and defaults — this table only
 * stores the values an admin has actually moved off default, as JSON text. A key with no row here is
 * at its default, which is also what makes the defaults changeable in code without a data migration.
 *
 * Secrets never live here (AGENTS.md §2 #6): those stay in the environment. What this holds is
 * operational policy, all of it safe to show an admin, none of it safe to let a member near.
 */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  /** JSON-encoded value. Parsed and bounds-checked against the registry on the way out. */
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  /**
   * Which admin last moved it. `ON DELETE SET NULL` — a setting outlives the person who changed it,
   * and removing a member must not be blocked by, or silently revert, a policy they set.
   */
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
});

/**
 * **One member's own preferences** (migration `0009`, ARCHITECTURE.md §4, §8; DESIGN.md §4.10).
 *
 * The sibling of `settings` above and deliberately a *different table*, because the two answer different
 * questions and are readable by different people. `settings` is household-wide policy, admin-only, and one
 * row per key for everybody. This is one row per key **per member**, readable and writable only by the
 * member it belongs to (`/api/me/preferences`, which takes no user id at all). Folding them together would
 * mean one table where some rows are policy and some are somebody's private choice, and the authorization
 * rule would have to be read off the key name.
 *
 * Same shape and the same reasoning as `settings` otherwise: JSON text against a registry
 * (`src/services/preferences.ts`) rather than a column per preference, so a new one is one entry instead of
 * a migration, and a key with no row *is* its default — which is what lets a default change in code later
 * without hunting for rows that happen to equal the old one.
 *
 * `ON DELETE CASCADE`, where `settings.updated_by` is `SET NULL` and `nodes.owner_user_id` is `RESTRICT`.
 * All three are deliberate and they differ because what is at stake differs: a member's files must not be
 * destroyed by deleting the person (§3 "Removing a member"), a policy must outlive whoever set it, and a
 * preference is neither — it is meaningless without the member, so it goes with them.
 *
 * No secret is ever a preference, for the same reason no secret is ever a setting (AGENTS.md §2 #6). What
 * lives here is how one person likes to be shown their own files.
 */
export const userPreferences = pgTable(
  'user_preferences',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    /** JSON-encoded value. Parsed and checked against the registry on the way out, as `settings` is. */
    value: text('value').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite primary key rather than a surrogate id: the natural key *is* (member, preference), and
    // making it the PK is what stops one member holding two values for one preference — the failure that
    // would make "which one is in force" a matter of row order.
    primaryKey({ columns: [t.userId, t.key], name: 'user_preferences_pk' }),
  ],
);

/**
 * **What the scheduled maintenance actually did, and when** (migration `0006`, ARCHITECTURE.md §8).
 *
 * ARCHITECTURE.md §9 says the cron pinger is optional and "nothing breaks if the pinger is never set
 * up; the maintenance simply never runs". That was true and it was the problem: there was no last-run
 * timestamp, no outcome anywhere, and no way for an admin to tell a pool that is repairing itself from
 * one that stopped months ago. Screen 9 kept reporting the pool healthy either way.
 *
 * One row per task per pass. The Overview reads the newest row per task and, when the newest is older
 * than the staleness setting (or absent), says so — silence is now a reportable state rather than the
 * absence of one.
 */
export const maintenanceRuns = pgTable(
  'maintenance_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The housekeeping task discriminator (`src/jobs/queue.ts` `HousekeepingTask`). */
    task: text('task').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    outcome: maintenanceOutcomeEnum('outcome').notNull().default('ok'),
    /**
     * One plain sentence for the admin — the counts this pass produced, already worded. Written here
     * rather than assembled in the frontend because the numbers mean different things per task and a
     * generic renderer would have to know all of them (AGENTS.md §2 #10 keeps that knowledge one side
     * of the boundary). Never carries a file name, an owner or a Drive address.
     */
    summary: text('summary').notNull().default(''),
    /** Populated only when `outcome` is `failed` — the safe message, never a stack or a token. */
    error: text('error'),
  },
  (t) => [index('maintenance_runs_task_idx').on(t.task, t.startedAt)],
);

/**
 * **What the admin did** (migration `0011`, ARCHITECTURE.md §8 `/api/audit`, DESIGN.md §4.12).
 *
 * `activity_log` above covers a *member's* uploads and deletions, and it is read by the admin on Screen 14.
 * This is the other direction and it had nothing: who linked or removed a Drive, changed an allowance, reset
 * a password, suspended somebody, moved a household setting. Every one of those is consequential, several are
 * irreversible, and until this table the only record was whatever the admin remembered.
 *
 * **This does not conflict with Screen 14's rule** that the admin's interface must never reveal a member's
 * file names, types or counts. That rule is about one subject — what a member has stored — and this table has
 * a different one: what the *admin* did. `subject` is deliberately a label the admin already sees on the
 * screen where the action happened (a member's display name, a pooled Drive's address, a setting's label) and
 * never a file, a node id, a token, a key or a key label.
 *
 * `actor_user_id` is `ON DELETE SET NULL` for the reason `settings.updated_by` is: the record of an action
 * has to outlive whoever took it, and removing an admin must neither be blocked by their history nor erase
 * it. A row whose actor is gone reads as "a removed admin", which is the truth.
 *
 * `action` is plain text against a TypeScript union rather than a `pgEnum`, following `maintenance_runs.task`
 * — the set of things an admin can do changes more often than a type in the database should, and a migration
 * per new action is how an audit log stops being extended.
 */
export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Who it was at the time, so a row stays readable after its actor is removed. Never an email. */
    actorName: text('actor_name'),
    /** One of `AdminAuditAction` (src/services/audit.ts). */
    action: text('action').notNull(),
    /** A label the admin already sees — a member's name, a Drive's address, a setting's label. Never a file. */
    subject: text('subject'),
    /** One already-worded sentence about what changed. Never a secret, never a file name. */
    detail: text('detail'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('admin_audit_log_occurred_idx').on(t.occurredAt)],
);

/**
 * **How full each pooled Drive was, sampled over time** (migration `0011`, the storage report in
 * ARCHITECTURE.md §8, DESIGN.md §4.12).
 *
 * Every capacity figure in the product before this was instantaneous: the Accounts screen and the Overview
 * both say how full a Drive is *now*, and neither can answer "is this filling up, and how fast" — which is
 * the question that decides whether a household needs another Drive before it needs one urgently.
 *
 * `stored_bytes` and `used_bytes` are both here on purpose and they are not the same number:
 * `used_bytes` is what Google says the whole Drive is using, including its owner's own photos and documents
 * (ARCHITECTURE.md §4), while `stored_bytes` is what PineVault itself put there, derived from
 * `chunk_locations`. A chart of one and a chart of the other answer different questions, and computing either
 * from the other is impossible.
 *
 * `ON DELETE CASCADE` against `google_accounts`, where `chunk_locations` is `RESTRICT`. The restrict is what
 * makes a Drive unable to leave while it still holds a copy of somebody's file; this is history *about* a
 * Drive, and a Drive that has left the pool must not be blocked from leaving by its own chart, nor leave
 * behind rows naming a Drive the pool no longer has.
 */
export const storageSamples = pgTable(
  'storage_samples',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sampledAt: timestamp('sampled_at', { withTimezone: true }).notNull().defaultNow(),
    googleAccountId: uuid('google_account_id')
      .notNull()
      .references(() => googleAccounts.id, { onDelete: 'cascade' }),
    totalBytes: bigint('total_bytes', { mode: 'number' }).notNull(),
    usedBytes: bigint('used_bytes', { mode: 'number' }).notNull(),
    /** What PineVault holds here, in ciphertext bytes — from `chunk_locations`, not from Google. */
    storedBytes: bigint('stored_bytes', { mode: 'number' }).notNull(),
    copies: integer('copies').notNull(),
  },
  (t) => [index('storage_samples_account_idx').on(t.googleAccountId, t.sampledAt)],
);

/**
 * **The pool's redundancy, sampled over time** (migration `0011`, the storage report in ARCHITECTURE.md §8).
 *
 * A separate table from {@link storageSamples} rather than nullable pool-level columns on it, because the
 * subject is different: this is one row per pass about the *pool*, that is one row per pass per *Drive*.
 * Folding them together would mean a table where half the columns are NULL on most rows and which row type
 * you are looking at has to be inferred from whether an id is set.
 *
 * `GET /api/accounts/pool-health` answers the same two counts for right now. This is what makes them a line
 * rather than a dot — the difference between "two files are down to one copy" and "two files have been down
 * to one copy for a fortnight and nothing is repairing them".
 */
export const redundancySamples = pgTable(
  'redundancy_samples',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sampledAt: timestamp('sampled_at', { withTimezone: true }).notNull().defaultNow(),
    /** Files with chunks at all — the denominator the two counts below are read against. */
    files: integer('files').notNull(),
    copies: integer('copies').notNull(),
    underReplicatedFiles: integer('under_replicated_files').notNull(),
    unrecoverableFiles: integer('unrecoverable_files').notNull(),
  },
  (t) => [index('redundancy_samples_sampled_idx').on(t.sampledAt)],
);

export const usersRelations = relations(users, ({ many }) => ({
  nodes: many(nodes),
  spaces: many(spaces),
  googleAccounts: many(googleAccounts),
}));

export const spacesRelations = relations(spaces, ({ one, many }) => ({
  owner: one(users, { fields: [spaces.ownerUserId], references: [users.id] }),
  nodes: many(nodes),
}));

export const nodesRelations = relations(nodes, ({ one, many }) => ({
  owner: one(users, { fields: [nodes.ownerUserId], references: [users.id] }),
  space: one(spaces, { fields: [nodes.spaceId], references: [spaces.id] }),
  parent: one(nodes, { fields: [nodes.parentId], references: [nodes.id] }),
  chunks: many(chunks),
}));

export const chunksRelations = relations(chunks, ({ one, many }) => ({
  node: one(nodes, { fields: [chunks.nodeId], references: [nodes.id] }),
  locations: many(chunkLocations),
}));

export const chunkLocationsRelations = relations(chunkLocations, ({ one }) => ({
  chunk: one(chunks, { fields: [chunkLocations.chunkId], references: [chunks.id] }),
  googleAccount: one(googleAccounts, {
    fields: [chunkLocations.googleAccountId],
    references: [googleAccounts.id],
  }),
}));
