// Covers **storing** one member's preferences (ARCHITECTURE.md §4 `user_preferences`, §8; DESIGN.md §4.10).
// The registry's own rules are pure and live in `preferenceRegistry.test.ts`, which runs without a database.
//
// Integration against the same Neon branch every other service test uses, one file at a time
// (vitest.config.ts) — so this half needs `TEST_DATABASE_URL` (ARCHITECTURE.md §9 "Running the tests").
//
// What is worth testing here is the one property that is genuinely about storage rather than about shape:
// **`defaultSpace` is authorized, not just validated.** It is the only preference carrying a reference, so
// it is the only one where getting it wrong is a cross-member data question rather than a cosmetic one
// (golden rule §2 #4) — and the only one whose stored value can stop being true underneath it.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { spaces, user, userPreferences, users } from '@/db/schema';
import { BadRequestError } from '@/lib/errors';
import { PREFERENCE_KEYS } from '@/services/preferenceRegistry';
import { listPreferences, resetPreference, updatePreferences } from '@/services/preferences';
import { generateSealedDataKey } from '@/services/userKeys';

/**
 * The storage half. Integration against the same Neon branch every other service test uses, one file at a
 * time (vitest.config.ts) — these rows are per-member so they do not interfere with anything, but the
 * `spaces` insert below shares the tree.
 */
describe('stored preferences', () => {
  const memberId = `test-${randomUUID()}`;
  const otherId = `test-${randomUUID()}`;
  let ownSpaceId = '';
  let otherSpaceId = '';

  beforeAll(async () => {
    for (const id of [memberId, otherId]) {
      await db.insert(user).values({
        id,
        name: 'Preferences Test Member',
        email: `${id}@pinevault.test`,
        emailVerified: false,
      });
      await db.insert(users).values({ id, role: 'member', quotaBytes: 1024 ** 3, dataKeySealed: generateSealedDataKey() });
    }
    const [own] = await db.insert(spaces).values({ ownerUserId: memberId, name: 'Prefs test' }).returning();
    const [other] = await db
      .insert(spaces)
      .values({ ownerUserId: otherId, name: 'Somebody else' })
      .returning();
    ownSpaceId = own.id;
    otherSpaceId = other.id;
  });

  afterAll(async () => {
    // `user_preferences` cascades from `users`, which cascades from Better Auth's `user` — so deleting the
    // two people is the whole cleanup, and that cascade being real is itself worth exercising.
    await db.delete(spaces).where(eq(spaces.ownerUserId, memberId));
    await db.delete(spaces).where(eq(spaces.ownerUserId, otherId));
    await db.delete(user).where(eq(user.id, memberId));
    await db.delete(user).where(eq(user.id, otherId));
    await pool.end();
  });

  it('reads as all-defaults for a member who has never set anything', async () => {
    const views = await listPreferences(memberId);
    expect(views).toHaveLength(PREFERENCE_KEYS.length);
    expect(views.every((view) => view.isDefault)).toBe(true);
    expect(views.find((view) => view.key === 'theme')?.value).toBe('light');
  });

  it('stores a change and reports it as no longer default', async () => {
    const views = await updatePreferences(memberId, { theme: 'system', density: 'compact' });
    const theme = views.find((view) => view.key === 'theme');
    expect(theme?.value).toBe('system');
    expect(theme?.isDefault).toBe(false);
    expect(views.find((view) => view.key === 'density')?.value).toBe('compact');
    // Untouched preferences are still reported, still at their defaults — the screen renders the whole set.
    expect(views.find((view) => view.key === 'dateFormat')?.isDefault).toBe(true);
  });

  it('resets by deleting the row rather than writing the default into it', async () => {
    await updatePreferences(memberId, { dateFormat: 'iso' });
    const views = await resetPreference(memberId, 'dateFormat');
    expect(views.find((view) => view.key === 'dateFormat')?.value).toBe('dmy');
    expect(views.find((view) => view.key === 'dateFormat')?.isDefault).toBe(true);
    const rows = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, memberId));
    expect(rows.some((row) => row.key === 'dateFormat')).toBe(false);
  });

  it('refuses a whole save when any one value is unacceptable', async () => {
    await expect(updatePreferences(memberId, { theme: 'light', density: 'cosy' })).rejects.toThrow(
      BadRequestError,
    );
    // All-or-nothing: the acceptable half of that request must not have landed.
    const views = await listPreferences(memberId);
    expect(views.find((view) => view.key === 'theme')?.value).toBe('system');
  });

  it('refuses an unknown key by name', async () => {
    await expect(updatePreferences(memberId, { replicaCount: '1' })).rejects.toThrow(BadRequestError);
  });

  it("refuses another member's space as a default, even though it is a real space", async () => {
    // The whole point of property 2. The id is well-formed and exists — the only thing wrong with it is
    // whose it is, which no amount of shape checking would catch.
    await expect(updatePreferences(memberId, { defaultSpace: otherSpaceId })).rejects.toThrow(
      BadRequestError,
    );
    await expect(updatePreferences(memberId, { defaultSpace: ownSpaceId })).resolves.toBeDefined();
  });

  it('treats a hand-edited unusable row as absent rather than handing it on', async () => {
    // The row a bounds change, a hand edit or a rolled-back release leaves behind. It must degrade to the
    // documented default (AGENTS.md §12 "fail safe"), not reach the frontend as `cosy`.
    await db
      .insert(userPreferences)
      .values({ userId: memberId, key: 'density', value: JSON.stringify('cosy') })
      .onConflictDoUpdate({
        target: [userPreferences.userId, userPreferences.key],
        set: { value: JSON.stringify('cosy') },
      });
    const views = await listPreferences(memberId);
    const density = views.find((view) => view.key === 'density');
    expect(density?.value).toBe('comfortable');
    expect(density?.isDefault).toBe(true);
  });

  it('treats unparseable JSON as absent too', async () => {
    await db
      .insert(userPreferences)
      .values({ userId: memberId, key: 'timestamps', value: 'not json' })
      .onConflictDoUpdate({
        target: [userPreferences.userId, userPreferences.key],
        set: { value: 'not json' },
      });
    expect((await listPreferences(memberId)).find((view) => view.key === 'timestamps')?.value).toBe(
      'relative',
    );
  });

  it('stops reporting a defaultSpace once that space is no longer the member\'s', async () => {
    await updatePreferences(memberId, { defaultSpace: ownSpaceId });
    expect((await listPreferences(memberId)).find((view) => view.key === 'defaultSpace')?.value).toBe(
      ownSpaceId,
    );

    await db.delete(spaces).where(eq(spaces.id, ownSpaceId));
    // Read back through the same path the app uses: a space that has gone reads as "the first one" rather
    // than as a dangling id the browser would ask for and be refused.
    const views = await listPreferences(memberId);
    expect(views.find((view) => view.key === 'defaultSpace')?.value).toBeNull();
    expect(views.find((view) => view.key === 'defaultSpace')?.isDefault).toBe(true);
  });

  it('keeps one member\'s preferences out of another\'s', async () => {
    await updatePreferences(memberId, { theme: 'dark' });
    const theirs = await listPreferences(otherId);
    expect(theirs.find((view) => view.key === 'theme')?.value).toBe('light');
    expect(theirs.every((view) => view.isDefault)).toBe(true);
  });
});
