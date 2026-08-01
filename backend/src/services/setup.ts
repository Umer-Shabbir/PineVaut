// The first-run setup checklist (Screens.md, ARCHITECTURE.md §9 "Deployment run-through") — five of
// that section's nine ordered steps are checkable or attestable from inside the app, and until now none
// of them were: an admin had to re-read a markdown file to know whether they'd finished setting up.
//
// Two are read directly (≥2 Drives linked, the cron pinger seen recently — both already computed
// elsewhere, by `accounts`/`maintenance`, and just re-shaped here into a checklist item). Three are
// self-attested, because nothing in this app *can* verify them (consent screen publishing status has no
// API, and a master key backup and a restore drill both happen outside anything the server can observe
// on its own): the consent screen and the master key are `settings` rows an admin ticks by hand
// (`services/settings.ts` `consentScreenPublished`, `masterKeyBackedUp`), and the restore drill is read
// from its own real result (`services/restoreDrill.ts`) rather than attested, since that one the app
// genuinely did run and record.
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { googleAccounts } from '@/db/schema';
import { getMaintenanceStatus } from '@/services/maintenance';
import { getDrillStatus } from '@/services/restoreDrill';
import { getSetting } from '@/services/settings';

export interface SetupChecklistItem {
  id:
    | 'accountsLinked'
    | 'maintenancePinger'
    | 'consentScreenPublished'
    | 'masterKeyBackedUp'
    | 'restoreDrillRun';
  label: string;
  done: boolean;
  /** One already-worded sentence for the admin — what "done" and "not done" each mean here. */
  detail: string;
  /** True for the three the app takes an admin's word for rather than verifying itself. */
  selfAttested: boolean;
}

export interface SetupChecklist {
  items: SetupChecklistItem[];
  /** How many of the five are done, for a plain "3 of 5" readout. */
  doneCount: number;
  total: number;
}

/**
 * The five checkable/attestable steps from ARCHITECTURE.md §9's deployment run-through, read together
 * because they are shown on one card in one breath — the same reasoning `getPoolReport` and
 * `GET /api/maintenance` already give for bundling unrelated facts behind one route.
 */
export async function getSetupChecklist(): Promise<SetupChecklist> {
  const [accountRow, maintenance, drill, consentAttested, keyAttested] = await Promise.all([
    db
      .select({ count: sql<string>`count(*)` })
      .from(googleAccounts)
      .where(and(eq(googleAccounts.status, 'active'), sql`${googleAccounts.pausedAt} is null`)),
    getMaintenanceStatus(),
    getDrillStatus(),
    getSetting('consentScreenPublished'),
    getSetting('masterKeyBackedUp'),
  ]);

  const activeAccounts = Number(accountRow[0]?.count ?? 0);
  const accountsLinked = activeAccounts >= 2;

  const items: SetupChecklistItem[] = [
    {
      id: 'accountsLinked',
      label: 'At least two Drives linked',
      done: accountsLinked,
      detail: accountsLinked
        ? `${activeAccounts} Drives are active in the pool.`
        : `Only ${activeAccounts} active Drive${activeAccounts === 1 ? '' : 's'} — uploads need at least 2 (ARCHITECTURE.md §8).`,
      selfAttested: false,
    },
    {
      id: 'maintenancePinger',
      label: 'Background upkeep seen recently',
      done: !maintenance.stale,
      detail: maintenance.neverRun
        ? 'The scheduled upkeep has never reported in — set up the cron pinger (ARCHITECTURE.md §9 step 7).'
        : maintenance.stale
          ? 'The scheduled upkeep has gone quiet longer than expected. Check the cron pinger is still running.'
          : 'The scheduled upkeep has reported in recently.',
      selfAttested: false,
    },
    {
      id: 'consentScreenPublished',
      label: 'Consent screen published to Production',
      done: consentAttested === 1,
      detail:
        consentAttested === 1
          ? 'Confirmed by an admin.'
          : "Not yet confirmed. A screen left in Testing expires every Drive's refresh token after 7 days.",
      selfAttested: true,
    },
    {
      id: 'masterKeyBackedUp',
      label: 'Master key backed up',
      done: keyAttested === 1,
      detail:
        keyAttested === 1
          ? 'Confirmed by an admin.'
          : 'Not yet confirmed. Losing it makes every stored file undecryptable.',
      selfAttested: true,
    },
    {
      id: 'restoreDrillRun',
      label: 'Restore drill run',
      done: drill.lastRunAt !== null && drill.outcome === 'ok',
      detail:
        drill.lastRunAt === null
          ? 'Never run. Settings → Recovery → Run restore drill proves the whole recovery path end to end.'
          : drill.outcome === 'ok'
            ? 'Last run succeeded.'
            : `Last run did not succeed: ${drill.summary ?? 'see Settings for details.'}`,
      selfAttested: false,
    },
  ];

  return { items, doneCount: items.filter((item) => item.done).length, total: items.length };
}
