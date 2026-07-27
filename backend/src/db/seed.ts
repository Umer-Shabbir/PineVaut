// Admin bootstrap seed — `pnpm db:seed`.
//
// Resolves DESIGN.md §8's "first admin bootstrap" decision: the first admin does not come
// from self-signup, it comes from the environment. Self-signup still produces a `member`
// (src/auth/index.ts), so nobody can promote themselves by registering first.
//
// Idempotent by design — safe to re-run on every deploy:
//   * account absent → created with ADMIN_PASSWORD, role `admin` on both `user` and `users`.
//   * account present → the admin role is re-asserted, and the password is left alone. An existing
//     password is never overwritten from the environment; use the admin UI to reset one.
//
// This is a one-shot script: it opens the pool, does its work, closes the pool and exits
// (AGENTS.md §2 #2 — nothing is left running). It never prints the password.
import { eq } from 'drizzle-orm';
import { auth } from '@/auth';
import { db, pool } from '@/db';
import { user, users } from '@/db/schema';
import { config } from '@/lib/config';
import { ensureStarterSpace } from '@/services/spaces';

async function seedAdmin(): Promise<string> {
  const seed = config.adminSeed;
  if (!seed) {
    throw new Error('Set ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_NAME in backend/.env before seeding.');
  }

  // Better Auth normalises emails to lower case on the way in, so look up the same form.
  const email = seed.email.toLowerCase();
  const [existing] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1);

  if (existing) {
    await db.update(user).set({ role: 'admin' }).where(eq(user.id, existing.id));
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, existing.id));
    // Also re-asserts the admin's own starter space, so an account created before spaces existed
    // has one after a re-seed rather than only after the migration's backfill (DESIGN.md §3).
    await ensureStarterSpace(existing.id);
    return `${email} already exists — confirmed as admin. Password left unchanged.`;
  }

  // Same path as the admin-created members in src/services/members.ts: better-auth owns identity
  // and password hashing (argon2, per src/auth/index.ts), and its create hook inserts the matching
  // `users` row. Called without headers, which is how better-auth's admin plugin recognises a
  // server-side call and skips its own session check.
  const created = await auth.api.createUser({
    body: {
      email,
      password: seed.password,
      name: seed.name,
      // Better Auth's own types only admit 'user' | 'admin' because no custom `roles` map is
      // configured; at runtime any string is accepted. Our vocabulary is 'admin' | 'member'
      // (ARCHITECTURE.md §4) — see the same cast in src/services/members.ts.
      role: 'admin' as unknown as 'admin' | 'user',
    },
  });

  await db
    .update(users)
    .set({ role: 'admin', ...(seed.quotaBytes !== undefined ? { quotaBytes: seed.quotaBytes } : {}) })
    .where(eq(users.id, created.user.id));

  return `Created admin ${email}. Sign in with the password from ADMIN_PASSWORD.`;
}

try {
  console.log(await seedAdmin());
} catch (err) {
  console.error(`Admin seed failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
