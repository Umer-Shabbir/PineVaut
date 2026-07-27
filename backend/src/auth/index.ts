// Better Auth config (backend/) — identity auth only (ARCHITECTURE.md §5). This is NOT the
// Google Drive token broker: that is a separate, out-of-scope concern (google_accounts table,
// ARCHITECTURE.md §5 "Resource OAuth"), never touched here.
// Mounted at /api/auth/* BEFORE express.json() in src/index.ts, per ARCHITECTURE.md §5.
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { admin } from 'better-auth/plugins/admin';
import { hash, verify } from '@node-rs/argon2';
import { config } from '@/lib/config';
import { db } from '@/db';
import { user, session, account, verification, users } from '@/db/schema';
import { ensureStarterSpace } from '@/services/spaces';

// What a member who signs themselves up starts with (DESIGN.md §8, decided 2026-07-27 — no longer the
// placeholder it was while §7 carried the open question). Public signup is a supported way in and always
// produces a `member`, so this has to be enough to actually use the vault without the admin granting
// anything first. An allowance is a promise rather than a reservation, so this commits no storage; the
// admin can change it any time from Screens.md Screen 13/14.
const DEFAULT_MEMBER_QUOTA_BYTES = 5 * 1024 ** 3; // 5 GiB

export const auth = betterAuth({
  baseURL: config.betterAuth.url,
  secret: config.betterAuth.secret,
  trustedOrigins: [config.frontendOrigin],
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: { user, session, account, verification },
  }),
  emailAndPassword: {
    enabled: true,
    // argon2 per AGENTS.md §3/§7 (Better Auth defaults to scrypt otherwise).
    password: {
      hash: (password) => hash(password),
      verify: ({ hash: encoded, password }) => verify(encoded, password),
    },
  },
  plugins: [
    // Member management + admin/member roles (ARCHITECTURE.md §5). `role` on the `user` table
    // mirrors `users.role` (ARCHITECTURE.md §4) — see src/services/members.ts for how the two
    // are kept in sync.
    admin({
      defaultRole: 'member',
      adminRoles: ['admin'],
    }),
  ],
  databaseHooks: {
    user: {
      create: {
        // Every better-auth `user` (self-signup via /api/auth/sign-up/email, or admin-created
        // via src/services/members.ts's createMember) needs a matching `users` row — our own
        // requireSession middleware (src/auth/middleware.ts) rejects sessions without one.
        // createMember immediately UPDATEs the row this creates with the admin-specified
        // role/quota, so this only ever inserts, never both insert and update the same row.
        //
        // It also needs somewhere to put files: every member has at least one space (DESIGN.md
        // §3), uncapped to start with, so a brand-new account opens onto a usable file browser
        // rather than an empty chooser.
        async after(createdUser) {
          await db.insert(users).values({
            id: createdUser.id,
            role: 'member',
            quotaBytes: DEFAULT_MEMBER_QUOTA_BYTES,
          });
          await ensureStarterSpace(createdUser.id);
        },
      },
    },
  },
});

export type Auth = typeof auth;
