// Covers the settings registry (ARCHITECTURE.md §11) — the layer every tunable in the system now
// reads through, which puts it squarely in AGENTS.md §12's "test the risky parts".
//
// Two properties do the work here, and neither is about the happy path:
//
//   1. **A bad stored value can never reach a consumer.** These are read by the chunk allocator, the
//      upload sweep and the sign-in rate limiter. A row hand-edited in the database, or left behind by
//      a registry whose bounds were later tightened, must degrade to the documented default rather
//      than be handed on (AGENTS.md §12 "fail safe").
//   2. **The floor on `replicaCount` holds.** ARCHITECTURE.md §7's guarantee is that losing one whole
//      account is survivable. Reaching 1 from an admin text field would void it more quietly than a
//      code change would, so the registry has to refuse.
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { settings, user, users } from '@/db/schema';
import { BadRequestError } from '@/lib/errors';
import {
  SETTING_DEFINITIONS,
  SETTING_KEYS,
  getSetting,
  invalidateSettingsCache,
  listSettings,
  resetSetting,
  updateSettings,
} from '@/services/settings';
import { generateSealedDataKey } from '@/services/userKeys';

const adminId = `test-${randomUUID()}`;

beforeAll(async () => {
  await db.insert(user).values({
    id: adminId,
    name: 'Settings Test Admin',
    email: `${adminId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: adminId, role: 'admin', quotaBytes: 1024 ** 3, dataKeySealed: generateSealedDataKey() });
});

afterEach(async () => {
  // Settings are global, so every test has to put the table back or the next one inherits its policy.
  await db.delete(settings).where(inArray(settings.key, SETTING_KEYS));
  invalidateSettingsCache();
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, adminId));
  await db.delete(user).where(eq(user.id, adminId));
  await pool.end();
});

describe('settings — defaults and reads', () => {
  it('returns the registry default for every key with no row', async () => {
    for (const key of SETTING_KEYS) {
      expect(await getSetting(key)).toBe(SETTING_DEFINITIONS[key].default);
    }
  });

  it('marks a setting as default until it is written, and not after', async () => {
    const before = (await listSettings()).find((s) => s.key === 'replicaCount');
    expect(before?.isDefault).toBe(true);

    await updateSettings({ replicaCount: 3 }, adminId);

    const after = (await listSettings()).find((s) => s.key === 'replicaCount');
    expect(after?.isDefault).toBe(false);
    expect(after?.value).toBe(3);
    expect(await getSetting('replicaCount')).toBe(3);
  });

  it('puts a setting back by deleting the row, not by writing the default into it', async () => {
    await updateSettings({ trashRetentionDays: 7 }, adminId);
    await resetSetting('trashRetentionDays');

    // The row going is what keeps a default changeable in code later without hunting for rows that
    // happen to equal the old one.
    const rows = await db.select().from(settings).where(eq(settings.key, 'trashRetentionDays'));
    expect(rows).toHaveLength(0);
    expect(await getSetting('trashRetentionDays')).toBe(
      SETTING_DEFINITIONS.trashRetentionDays.default,
    );
  });
});

describe('settings — a bad value never reaches a consumer', () => {
  it('ignores a stored value outside the registry bounds and uses the default', async () => {
    // Written straight to the table, bypassing `updateSettings` — this is the hand-edited row, or the
    // row left behind when a bound was tightened in a later release.
    await db.insert(settings).values({ key: 'replicaCount', value: '99', updatedBy: adminId });
    invalidateSettingsCache();

    expect(await getSetting('replicaCount')).toBe(SETTING_DEFINITIONS.replicaCount.default);
    // And it is reported as default, so the admin screen doesn't show 99 as if it were in force.
    expect((await listSettings()).find((s) => s.key === 'replicaCount')?.isDefault).toBe(true);
  });

  it('ignores an unparseable or non-numeric stored value', async () => {
    await db.insert(settings).values({ key: 'chunkSizeBytes', value: 'not json', updatedBy: adminId });
    invalidateSettingsCache();
    expect(await getSetting('chunkSizeBytes')).toBe(SETTING_DEFINITIONS.chunkSizeBytes.default);

    await db.update(settings).set({ value: '"8"' }).where(eq(settings.key, 'chunkSizeBytes'));
    invalidateSettingsCache();
    expect(await getSetting('chunkSizeBytes')).toBe(SETTING_DEFINITIONS.chunkSizeBytes.default);
  });

  it('ignores a key that is not in the registry', async () => {
    await db.insert(settings).values({ key: 'notARealSetting', value: '1', updatedBy: adminId });
    invalidateSettingsCache();
    expect((await listSettings()).map((s) => s.key)).not.toContain('notARealSetting');
    await db.delete(settings).where(eq(settings.key, 'notARealSetting'));
  });
});

describe('settings — writes are refused rather than clamped', () => {
  it('refuses a replica count below the floor ARCHITECTURE.md §7 depends on', async () => {
    await expect(updateSettings({ replicaCount: 1 }, adminId)).rejects.toBeInstanceOf(BadRequestError);
    expect(await getSetting('replicaCount')).toBe(SETTING_DEFINITIONS.replicaCount.default);
  });

  it('refuses above the ceiling, and says what would have been accepted', async () => {
    await expect(updateSettings({ replicaCount: 7 }, adminId)).rejects.toThrow(/between 2 and 6/);
  });

  it('refuses a non-integer', async () => {
    await expect(updateSettings({ trashRetentionDays: 1.5 }, adminId)).rejects.toBeInstanceOf(
      BadRequestError,
    );
  });

  it('writes all of a batch or none of it', async () => {
    await expect(
      updateSettings({ trashRetentionDays: 14, replicaCount: 99 }, adminId),
    ).rejects.toBeInstanceOf(BadRequestError);

    // The valid half must not have landed: half-saved policy is worse than a rejected form.
    expect(await getSetting('trashRetentionDays')).toBe(SETTING_DEFINITIONS.trashRetentionDays.default);
  });

  it('records who changed it', async () => {
    await updateSettings({ signInAttemptsPerMinute: 5 }, adminId);
    const [row] = await db.select().from(settings).where(eq(settings.key, 'signInAttemptsPerMinute'));
    expect(row.updatedBy).toBe(adminId);
  });
});

describe('settings — the registry itself', () => {
  it('gives every setting a default inside its own bounds', () => {
    // A default outside its bounds would be rejected on save but silently in force until then — the
    // registry contradicting itself, and the sort of thing only a test catches.
    for (const key of SETTING_KEYS) {
      const definition = SETTING_DEFINITIONS[key];
      expect(Number.isInteger(definition.default)).toBe(true);
      expect(definition.default).toBeGreaterThanOrEqual(definition.min);
      expect(definition.default).toBeLessThanOrEqual(definition.max);
      expect(definition.min).toBeLessThan(definition.max);
    }
  });

  it('gives every setting a label and a sentence saying what moving it does', () => {
    for (const key of SETTING_KEYS) {
      expect(SETTING_DEFINITIONS[key].label.length).toBeGreaterThan(0);
      expect(SETTING_DEFINITIONS[key].help.length).toBeGreaterThan(0);
    }
  });
});
