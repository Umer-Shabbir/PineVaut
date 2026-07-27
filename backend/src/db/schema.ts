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
import { relations } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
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
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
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
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('nodes_owner_space_parent_idx').on(t.ownerUserId, t.spaceId, t.parentId),
    index('nodes_parent_idx').on(t.parentId),
  ],
);

// File content split into fixed-size, individually encrypted chunks (ARCHITECTURE.md §4, §6).
// Written by the upload job (src/jobs/uploadProcessor.ts).
//   `size_bytes` is the *plaintext* length of the chunk, so summing them gives the file size.
//   `nonce`      is the base64 AES-256-GCM IV; the key is never stored, it is re-derived from the
//                master key and this row's id (src/lib/chunkCrypto.ts, AGENTS.md §2 #6).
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
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('chunks_node_index_idx').on(t.nodeId, t.index)],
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
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('chunk_locations_chunk_idx').on(t.chunkId)],
);

// Optional mirror of pg-boss queue state for the UI progress view (ActivityPanel/UploadTray on
// Screens.md Screen 8) — pg-boss itself owns the real queue in its own schema.
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    nodeId: uuid('node_id').references(() => nodes.id, { onDelete: 'set null' }),
    status: jobStatusEnum('status').notNull().default('queued'),
    progress: integer('progress'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('jobs_node_idx').on(t.nodeId)],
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
