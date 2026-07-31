// /api/settings/* — the operator-tunable settings (ARCHITECTURE.md §8, §11; DESIGN.md §4.6).
// Admin-only throughout, like /api/accounts and /api/members: these are household-wide policy, and a
// member changing the replica count or the sign-in limit is not a thing this product has a concept for
// (AGENTS.md §2 #11 is the same argument one level up).
//
// Handlers stay thin (AGENTS.md §4): parse, authorize, call the service, shape the response. All the
// bounds checking lives in src/services/settings.ts, so the API and any future caller enforce the same
// rules rather than two copies of them.
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireSession } from '@/auth/middleware';
import { setDriveRetryAttempts } from '@/drive/client';
import { recordAdminAction } from '@/services/audit';
import {
  SETTING_DEFINITIONS,
  SETTING_KEYS,
  getSetting,
  isSettingKey,
  listSettings,
  resetSetting,
  updateSettings,
  type SettingKey,
  type SettingView,
} from '@/services/settings';

export const settingsRouter = Router();

settingsRouter.use(requireSession, requireAdmin);

function toDto(view: SettingView) {
  return {
    key: view.key,
    value: view.value,
    isDefault: view.isDefault,
    label: view.definition.label,
    help: view.definition.help,
    group: view.definition.group,
    unit: view.definition.unit,
    default: view.definition.default,
    min: view.definition.min,
    max: view.definition.max,
    appliesToNewWorkOnly: view.definition.appliesToNewWorkOnly ?? false,
  };
}

/**
 * Pushes settings that live outside the database into the modules that hold them.
 *
 * Only one so far: the Drive client keeps its retry ceiling in a module variable because importing
 * `db` there would put database access in the file that carries bearer tokens (src/drive/client.ts).
 * Called after every write so a saved value takes effect without a restart, and at boot from
 * src/index.ts so a cold start picks up what was saved before it.
 */
export async function applyRuntimeSettings(): Promise<void> {
  setDriveRetryAttempts(await getSetting('driveRetryMaxAttempts'));
}

settingsRouter.get('/', async (_req, res, next) => {
  try {
    res.json({ settings: (await listSettings()).map(toDto) });
  } catch (err) {
    next(err);
  }
});

/**
 * `{ "replicaCount": 3, "trashRetentionDays": 14 }` — a partial map, so the screen can save one field
 * or the whole form with the same request. Unknown keys and out-of-range values are refused as a whole
 * rather than partially applied: half-saved policy is worse than a rejected form.
 */
const updateSchema = z
  .record(z.string(), z.number().int())
  .refine((body) => Object.keys(body).every(isSettingKey), { message: 'unknown setting' });

settingsRouter.patch('/', async (req, res, next) => {
  try {
    const changes = updateSchema.parse(req.body) as Partial<Record<SettingKey, number>>;
    const updated = await updateSettings(changes, req.authUser!.id);
    await applyRuntimeSettings();
    // One row per setting actually changed, rather than one row for the request. A form save that moved the
    // replica count and the trash retention is two policy decisions, and an admin reading the log later is
    // looking for one of them (src/services/audit.ts).
    //
    // `settings.updated_by` already records who last touched each key, but only the *latest* who — it is a
    // column on the current value, not a history. This is the history.
    //
    // The setting's label rather than its key, because the label is what the admin was looking at when they
    // moved it. No setting is ever a secret (ARCHITECTURE.md §11), so the value can be stated plainly.
    for (const view of updated) {
      if (!(view.key in changes)) continue;
      await recordAdminAction(req.authUser!, {
        action: 'setting.changed',
        subject: view.definition.label,
        detail: `Set to ${view.value}${view.definition.unit === 'count' ? '' : ` ${view.definition.unit}`}.`,
      });
    }
    res.json({ settings: updated.map(toDto) });
  } catch (err) {
    next(err);
  }
});

const keyParamSchema = z.object({ key: z.enum(SETTING_KEYS as [SettingKey, ...SettingKey[]]) });

/** Back to the registry's default — which deletes the row rather than writing the default into it. */
settingsRouter.delete('/:key', async (req, res, next) => {
  try {
    const { key } = keyParamSchema.parse(req.params);
    const updated = await resetSetting(key);
    await applyRuntimeSettings();
    // Its own action rather than a `setting.changed` that happens to hold the default value, because they are
    // not the same decision: a reset means "follow the default from now on", so the key keeps tracking a
    // default that a later version of PineVault may move (ARCHITECTURE.md §11 — a key with no row *is* its
    // default). A log saying only "set to 3" would lose that.
    const definition = SETTING_DEFINITIONS[key];
    await recordAdminAction(req.authUser!, {
      action: 'setting.reset',
      subject: definition.label,
      detail: `Back to the default of ${definition.default}${definition.unit === 'count' ? '' : ` ${definition.unit}`}.`,
    });
    res.json({ settings: updated.map(toDto) });
  } catch (err) {
    next(err);
  }
});
