// Shared teardown for the database-backed tests. Imported only by `*.test.ts` files — nothing in the
// running app touches this.
//
// Why it exists: most tests here are scoped to their own user and can't disturb anything else, but the
// pool is genuinely global. The chunk allocator chooses from every active `google_accounts` row and the
// removal preflight counts them (src/services/storage.ts, src/services/accounts.ts), so a run that
// crashes before its `afterAll` leaves synthetic accounts behind that silently change what the *next*
// run sees — and the suite stays red until someone cleans the database by hand.
//
// Reaping at the start of those tests makes them self-healing instead. Deliberately narrow: it matches
// only ids carrying the synthetic `test-` prefix every fixture user is created with, so a real
// household member (or the seeded admin) can never be caught by it.
import { eq, inArray, like, not } from 'drizzle-orm';
import { db } from '@/db';
import { googleAccounts, jobs, nodes, spaces, user, users } from '@/db/schema';

const TEST_USER_PREFIX = 'test-';

/**
 * Refuses to run a pool-wide test against a database that has real Drives linked.
 *
 * Some of this suite reads state that is genuinely global: the chunk allocator chooses from every
 * active `google_accounts` row, the removal preflight counts them, and the rebuild scan walks every
 * chunk (src/services/storage.ts, src/services/accounts.ts). A test that says "an empty pool refuses"
 * is really saying "a pool containing only what I created refuses" — so one real linked Drive turns
 * it into an assertion about the household's actual storage, and it fails for a reason that looks
 * nothing like the cause. That happened: two Drives were linked to the dev branch and twelve
 * assertions across three files started failing with placements onto accounts no test had made.
 *
 * `reapStrayTestFixtures` cannot help here and must not try — it is deliberately scoped to the
 * synthetic `test-` prefix precisely so it can never delete a real household's pooled Drive.
 *
 * So this fails fast with the remedy instead, and names no Google address: a test log is not a place
 * to print which accounts the household has linked (AGENTS.md §7).
 */
export async function assertPoolIsolated(): Promise<void> {
  const foreign = await db
    .select({ id: googleAccounts.id })
    .from(googleAccounts)
    .where(not(like(googleAccounts.ownerUserId, `${TEST_USER_PREFIX}%`)));
  if (foreign.length === 0) return;

  throw new Error(
    [
      `This database has ${foreign.length} pooled Google Drive(s) that no test created.`,
      '',
      'The tests in this file read pool-wide state (the chunk allocator, the removal preflight and',
      'the rebuild scan all consider every active google_accounts row), so they can only be trusted',
      'against a database whose pool is empty. They are not deleted automatically — a real linked',
      'Drive is the household\'s, not a fixture.',
      '',
      'Fix: create a second Neon branch and set TEST_DATABASE_URL to it in backend/.env. It is used',
      'only when NODE_ENV=test, so it cannot affect `pnpm dev` or a deployment. Run `pnpm db:migrate`',
      'against that branch once (with DATABASE_URL pointed at it, since drizzle-kit reads that).',
      'See ARCHITECTURE.md §9 "Running the tests".',
    ].join('\n'),
  );
}

/**
 * Removes every fixture user left over from an earlier run, and everything hanging off them, in
 * foreign-key order: job rows before the nodes they point at (`jobs.node_id` is ON DELETE SET NULL, so
 * afterwards they'd be unidentifiable), nodes before spaces and accounts (`chunk_locations` is ON
 * DELETE RESTRICT against accounts, and chunks cascade from nodes), then the two user tables.
 */
export async function reapStrayTestFixtures(): Promise<void> {
  const strays = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.id, `${TEST_USER_PREFIX}%`));
  if (strays.length === 0) return;

  const ids = strays.map((s) => s.id);

  const strayNodes = await db.select({ id: nodes.id }).from(nodes).where(inArray(nodes.ownerUserId, ids));
  if (strayNodes.length > 0) {
    await db.delete(jobs).where(
      inArray(
        jobs.nodeId,
        strayNodes.map((n) => n.id),
      ),
    );
  }

  await db.delete(nodes).where(inArray(nodes.ownerUserId, ids));
  await db.delete(googleAccounts).where(inArray(googleAccounts.ownerUserId, ids));
  await db.delete(spaces).where(inArray(spaces.ownerUserId, ids));
  await db.delete(users).where(inArray(users.id, ids));
  await db.delete(user).where(inArray(user.id, ids));
}

/** The same teardown for one owner — what a test's own `afterAll` needs. */
export async function removeTestOwner(ownerUserId: string): Promise<void> {
  const owned = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.ownerUserId, ownerUserId));
  if (owned.length > 0) {
    await db.delete(jobs).where(
      inArray(
        jobs.nodeId,
        owned.map((n) => n.id),
      ),
    );
  }

  await db.delete(nodes).where(eq(nodes.ownerUserId, ownerUserId));
  await db.delete(googleAccounts).where(eq(googleAccounts.ownerUserId, ownerUserId));
  await db.delete(spaces).where(eq(spaces.ownerUserId, ownerUserId));
  await db.delete(users).where(eq(users.id, ownerUserId));
  await db.delete(user).where(eq(user.id, ownerUserId));
}
