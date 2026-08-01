import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { AttentionBanner } from '@/components/AttentionBanner';
import type { AttentionTone } from '@/components/AttentionBanner';
import { Card, CardFooterLink } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Meter } from '@/components/Meter';
import type { MeterTone } from '@/components/Meter';
import { PageHeader } from '@/components/PageHeader';
import { SectionLabel } from '@/components/SectionLabel';
import { SegmentedControl } from '@/components/SegmentedControl';
import type { Segment } from '@/components/SegmentedControl';
import { SetupChecklistCard } from '@/components/SetupChecklistCard';
import { useAuthOutletContext } from '@/lib/authContext';
import { formatBytes, formatRelativeTime } from '@/lib/format';
import * as membersApi from '@/api/members';
import * as accountsApi from '@/api/accounts';
import * as settingsApi from '@/api/settings';
import * as setupApi from '@/api/setup';
import type { HouseholdMember } from '@/types/members';
import type { PoolAccount, PoolHealth } from '@/types/accounts';
import type { PoolReport } from '@/types/pool';
import type { MaintenanceStatus } from '@/types/settings';
import type { SetupChecklist } from '@/types/setup';
import './Overview.css';

type PoolView = 'healthy' | 'problems' | 'allocation';

interface AttentionItem {
  id: string;
  tone: AttentionTone;
  message: string;
  action: { label: string; to: string };
}

/**
 * What an account contributes to the picture, worked out once and then read by the bar, the legend
 * and the attention list — so the colour of a segment, the colour of its dot and whether it raises
 * an item can never disagree.
 */
interface AccountReading {
  account: PoolAccount;
  tone: MeterTone;
  /** The free-space line under the bar. Colour-matched to `tone`, and never colour alone. */
  detail: string;
  /** null where the Drive can't be read at all — a dash, not a zero (see Meter's `readout`). */
  usedRatio: number | null;
}

function pluralFiles(count: number): string {
  return count === 1 ? '1 file' : `${count} files`;
}

function ReassuringIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="20" cy="20" r="13" stroke="currentColor" strokeWidth="1.4" />
      <path d="M14.5 20.5l3.6 3.6 7.4-8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function AlertEmptyIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M20 7l15.5 27H4.5L20 7Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M20 17v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="29" r="1.2" fill="currentColor" />
    </svg>
  );
}

/**
 * Screens.md Screen 9 — the admin's overview of the pool. Rendered only under RequireAdmin
 * (App.tsx). Called Health until 2026-07-28; the screen was always an overview and the docs always
 * said so, and the route followed the label.
 *
 * The shape is the design pass's reference screen: pool figures and a capacity bar, then whatever
 * needs attention as a stack of tone-railed banners, then the two roll-up cards that hand off to
 * Members and Accounts. The segmented control at the top switches which of the three readings of
 * the pool the middle of the page is showing — problems by default, because that is the one the
 * admin came for, and it says how many before they choose.
 */
export default function Overview() {
  const navigate = useNavigate();
  const { user } = useAuthOutletContext();
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [accounts, setAccounts] = useState<PoolAccount[]>([]);
  const [poolHealth, setPoolHealth] = useState<PoolHealth>({ underReplicatedFiles: 0, unrecoverableFiles: 0 });
  const [maintenance, setMaintenance] = useState<MaintenanceStatus | null>(null);
  /**
   * The three things this page cannot work out from the account list and the roster: where the allocation
   * warning threshold is, how much headroom the pool is holding back, and whether the grants look like a
   * consent screen still in Testing.
   *
   * Null when it could not be read, and every use below falls back to what this page already computed for
   * itself — the guardrail becomes the plain over-allocation caution it always was, and the consent
   * heuristic simply says nothing. A page that failed because a new summary was unavailable would be a worse
   * failure than the ones it exists to surface (the same argument the maintenance status carries).
   */
  const [poolReport, setPoolReport] = useState<PoolReport | null>(null);
  /**
   * The first-run setup checklist (ARCHITECTURE.md §9 "Deployment run-through", §8 `/api/setup`). Null
   * while unavailable — same posture as `poolReport` and `maintenance`: a page that failed to load
   * because a five-item checklist couldn't be fetched would be a worse failure than the ones it exists
   * to surface, so the card simply doesn't render rather than taking the whole page down with it.
   */
  const [checklist, setChecklist] = useState<SetupChecklist | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [view, setView] = useState<PoolView | null>(null);

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [memberRows, accountRows, health, maintenanceStatus, report, setupChecklist] = await Promise.all([
          membersApi.listMembers(),
          accountsApi.listAccounts(),
          accountsApi.getPoolHealth(),
          // Deliberately not allowed to take the screen down with it. Everything else here is the
          // pool's own state; this is a report *about* the upkeep, and a page that fails to load
          // because maintenance reporting is unavailable would be a worse failure than the one it is
          // there to surface.
          settingsApi.getMaintenanceStatus().catch(() => null),
          // Same reasoning, one step further: this one only sharpens figures the page already has.
          accountsApi.getPoolReport().catch(() => null),
          // Same posture again: the checklist is a convenience view over facts the page already has or
          // can do without, never a reason the rest of the Overview fails to render.
          setupApi.getSetupChecklist().catch(() => null),
        ]);
        if (cancelled) return;
        setMembers(memberRows);
        setAccounts(accountRows);
        setPoolHealth(health);
        setMaintenance(maintenanceStatus);
        setPoolReport(report);
        setChecklist(setupChecklist);
        setLoadState('loaded');
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  function retryLoad() {
    setLoadState('loading');
    setReloadToken((t) => t + 1);
  }

  /**
   * Flips one of the two self-attested checklist items. Both are ordinary registry settings
   * (`consentScreenPublished`, `masterKeyBackedUp`) — this is the same `PATCH /api/settings` the
   * Settings screen itself uses, so there is exactly one write path for a setting rather than a second
   * one invented for this card. Re-fetches the checklist afterwards rather than optimistically flipping
   * the local `done` flag, since the server's bounds check is the one source of truth for what actually
   * got saved.
   */
  async function handleToggleAttested(id: 'consentScreenPublished' | 'masterKeyBackedUp', done: boolean) {
    await settingsApi.updateSettings({ [id]: done ? 1 : 0 });
    const next = await setupApi.getSetupChecklist().catch(() => null);
    if (next) setChecklist(next);
  }

  const totalCapacity = accounts.reduce((sum, a) => sum + a.totalBytes, 0);
  const totalUsed = accounts.reduce((sum, a) => sum + a.usedBytes, 0);
  const totalFree = Math.max(totalCapacity - totalUsed, 0);
  const totalPromised = members.reduce((sum, m) => sum + m.quotaBytes, 0);
  const overAllocatedBy = totalPromised - totalCapacity;
  const isOverAllocated = overAllocatedBy > 0;

  /**
   * The guardrail state (Design.md §4.4, §4.12).
   *
   * §4.4 has always permitted promising more than the pool holds, and this page has always said so *once it
   * had happened*. The missing half of warn-don't-block was the warning on the way there — a threshold, set
   * by the admin, that speaks before the line is crossed. It comes from the server because the threshold is
   * household policy the browser has no other way to read.
   *
   * Falls back to the page's own arithmetic when the report is unavailable, so the caution an admin is used
   * to seeing never disappears just because a summary failed. The `over` tier is deliberately derived from
   * whichever source is present rather than trusted only from the server: they are computing the same thing.
   */
  const allocationState: 'ok' | 'warning' | 'over' =
    poolReport?.allocation.state ?? (isOverAllocated ? 'over' : 'ok');
  const warnAtPercent = poolReport?.allocation.warnAtPercent ?? null;
  const promisedPercent =
    poolReport?.allocation.promisedPercent ??
    (totalCapacity > 0 ? Math.round((totalPromised / totalCapacity) * 100) : 0);

  // The admin's own threshold (`settings.accountNearFullPercent`), falling back to what this page always
  // used when the report is unavailable — the same fallback shape `warnAtPercent` above uses, so a
  // summary that failed to load never silently stops a Drive from being flagged as full.
  const accountNearFullRatio = (poolReport?.alerts.accountNearFullPercent ?? 90) / 100;

  const readings = useMemo<AccountReading[]>(
    () =>
      accounts.map((account) => {
        const usedRatio = account.totalBytes > 0 ? account.usedBytes / account.totalBytes : 0;
        const freeBytes = Math.max(account.totalBytes - account.usedBytes, 0);

        // A Drive whose permission has lapsed or that is reporting an error isn't "0% full" — it is
        // unreadable, and drawing it as empty green space would be the pool claiming room it may not
        // have. It goes grey with no percentage.
        if (account.status === 'expired') {
          return { account, tone: 'neutral', detail: 'Access lost', usedRatio: null };
        }
        if (account.status === 'error') {
          return { account, tone: 'neutral', detail: 'Not responding', usedRatio: null };
        }
        if (account.status === 'leaving') {
          return { account, tone: 'neutral', detail: 'Leaving the pool', usedRatio };
        }
        if (usedRatio >= accountNearFullRatio) {
          return {
            account,
            tone: 'warning',
            detail: `${formatBytes(freeBytes)} free — ${Math.round(usedRatio * 100)}% full`,
            usedRatio,
          };
        }
        return { account, tone: 'accent', detail: `${formatBytes(freeBytes)} free`, usedRatio };
      }),
    [accounts, accountNearFullRatio],
  );

  const healthyReadings = readings.filter((r) => r.tone === 'accent');

  // A Drive on its way out is counted separately rather than folded into either side (Screens.md
  // Screen 10). It isn't healthy — it is leaving — but it also raises no item in the attention list
  // below, and "1 needs attention" with nothing listed is exactly the kind of unexplained number an
  // admin surface must not produce (DESIGN.md §5, "admin surfaces are diagnostic").
  const departingCount = readings.filter((r) => r.account.status === 'leaving').length;
  const needAttentionCount = readings.length - healthyReadings.length - departingCount;

  // Ordered by urgency (Screens.md Screen 9), not by symmetry or array order: a lapsed or broken
  // account blocks replication entirely, which outranks a capacity warning, which outranks
  // redundancy. Over-allocation is last — it is a fact about promises, not about the pool.
  const attentionItems = useMemo<AttentionItem[]>(() => {
    const accountIssues: AttentionItem[] = [];
    const capacityIssues: AttentionItem[] = [];

    /**
     * Maintenance not running outranks everything else on this list, and that ordering is the point.
     *
     * ARCHITECTURE.md §9 says the cron pinger is optional and "nothing breaks if the pinger is never
     * set up; the maintenance simply never runs". What that leaves is a pool that has silently stopped
     * repairing itself while this screen keeps reporting it healthy — and every figure below is
     * *computed from the same data the maintenance is supposed to be correcting*, so they are not
     * independent readings. A stale pipeline makes the rest of this page less trustworthy, not equally
     * trustworthy, which is why it is stated before them rather than after.
     */
    const pipelineIssues: AttentionItem[] = [];
    if (maintenance?.stale) {
      pipelineIssues.push({
        id: 'maintenance-stale',
        tone: 'danger',
        message: maintenance.neverRun
          ? 'Background upkeep has never run. Missing copies are not being rebuilt, lapsed Drive permissions are not being noticed, and nothing below has been re-checked. The figures on this page may be out of date.'
          : `Background upkeep last reported in ${formatRelativeTime(maintenance.lastActivityAt ?? '')} and is overdue. Missing copies are not being rebuilt, and the figures on this page may be out of date.`,
        action: { label: 'See maintenance', to: '/settings' },
      });
    }

    /**
     * The consent screen still in Testing (Architecture.md §9).
     *
     * §9 calls that publishing setting "the single most consequential setting on this list" and says plainly
     * that nothing in the app can detect or compensate for it: an unpublished Google app's refresh tokens
     * expire after seven days, and no API reports the status. So every Drive quietly loses access a week
     * after it is linked, forever, and the only symptom is the lapsed-permission banners below — which an
     * admin fixes one by one, by re-linking, which buys another seven days.
     *
     * This cannot read the setting. It reads the *signature*: grants that started and lapsed about a week
     * later, on more than one Drive. Placed with the pipeline issues rather than among the account ones
     * because it is the likely **cause** of those, and an admin who reconnects five Drives without being
     * told this will be doing it again next week.
     *
     * It is a heuristic, and it is worded as one — it names the setting to go and check, shows the evidence,
     * and never claims to have found the cause.
     */
    const consent = poolReport?.consentScreen;
    if (consent?.likelyTesting) {
      pipelineIssues.push({
        id: 'consent-screen-testing',
        tone: 'danger',
        message: `Drive permissions here keep lapsing about a week after they are granted — ${consent.affectedAccounts} Drives so far, the quickest after ${consent.shortestLifetimeDays ?? 7} days. That is the signature of a Google OAuth consent screen still set to Testing, which expires access after seven days no matter what PineVault does. Check the publishing status in the Google Cloud console and set it to In production; reconnecting Drives will not fix it.`,
        action: { label: 'See the Drives', to: '/accounts' },
      });
    }

    readings.forEach(({ account, usedRatio }) => {
      if (account.status === 'expired') {
        accountIssues.push({
          id: `${account.id}-expired`,
          tone: 'danger',
          message: `${account.googleEmail} lost its Drive access. Files stored on this account are inaccessible until it is reconnected.`,
          action: { label: 'Reconnect account', to: '/accounts' },
        });
      } else if (account.status === 'error') {
        accountIssues.push({
          id: `${account.id}-error`,
          tone: 'danger',
          message: `${account.googleEmail} is reporting an error, so PineVault can't read or write to it right now.`,
          action: { label: 'View account', to: '/accounts' },
        });
      } else if (usedRatio !== null && usedRatio >= accountNearFullRatio) {
        capacityIssues.push({
          id: `${account.id}-full`,
          tone: 'warning',
          message: `${account.googleEmail} is ${Math.round(usedRatio * 100)}% full — ${formatBytes(account.usedBytes)} used of ${formatBytes(account.totalBytes)}. Uploads stop routing to this account once it reaches capacity.`,
          action: { label: 'Manage storage', to: '/accounts' },
        });
      }
    });

    // The lost-file line first within redundancy: "already gone" outranks "one Drive away from
    // gone". The two counts overlap — a file with a missing piece is also under-replicated — so the
    // second subtracts the first rather than double-reporting it.
    const redundancyIssues: AttentionItem[] = [];
    if (poolHealth.unrecoverableFiles > 0) {
      redundancyIssues.push({
        id: 'unrecoverable',
        tone: 'danger',
        message: `${pluralFiles(poolHealth.unrecoverableFiles)} no longer have any copy in the pool and cannot be rebuilt.`,
        action: { label: 'Review files', to: '/accounts' },
      });
    }
    const thinFiles = poolHealth.underReplicatedFiles - poolHealth.unrecoverableFiles;
    const underReplicatedWarnCount = poolReport?.alerts.underReplicatedWarnCount ?? 0;
    if (thinFiles > underReplicatedWarnCount) {
      redundancyIssues.push({
        id: 'under-replicated',
        tone: 'warning',
        message: `${pluralFiles(thinFiles)} exist in only one copy. If the account holding them becomes unavailable, those files cannot be recovered.`,
        action: { label: 'Review files', to: '/accounts' },
      });
    }

    return [...pipelineIssues, ...accountIssues, ...capacityIssues, ...redundancyIssues];
  }, [readings, poolHealth, maintenance, poolReport, accountNearFullRatio]);

  // Chosen from the data on first load rather than defaulted to a constant: land on the problems if
  // there are any, and on the reassuring view if there are not. `view` stays null until the admin
  // picks one, so this keeps tracking the data through a refresh but stops the moment they choose.
  const activeView: PoolView = view ?? (attentionItems.length > 0 ? 'problems' : 'healthy');

  const segments: Segment<PoolView>[] = [
    { value: 'healthy', label: 'Healthy' },
    {
      value: 'problems',
      label: attentionItems.length === 1 ? '1 problem' : `${attentionItems.length} problems`,
      disabled: attentionItems.length === 0,
    },
    // Three labels for three states. "Nearly allocated" is the one that is new, and it is worth a distinct
    // word rather than a tone on "Allocation": a segmented control that only changes colour would be
    // carrying the warning in colour alone, which Screen 9's universal rules forbid.
    {
      value: 'allocation',
      label:
        allocationState === 'over'
          ? 'Over-allocated'
          : allocationState === 'warning'
            ? 'Nearly allocated'
            : 'Allocation',
    },
  ];

  const summary =
    attentionItems.length === 0
      ? 'Everything in the pool is healthy.'
      : attentionItems.length === 1
        ? '1 item needs your attention.'
        : `${attentionItems.length} items need your attention.`;

  const shellProps = {
    role: 'admin' as const,
    displayName: user.displayName,
    email: user.email,
    usedBytes: user.usedBytes,
    quotaBytes: user.quotaBytes,
    breadcrumbItems: [{ id: null, label: 'Overview' }],
    onNavigateBreadcrumb: () => {},
    onUploadClick: () => {},
    maintenanceMode: user.maintenanceMode,
  };

  if (loadState === 'error') {
    return (
      <AppShell {...shellProps}>
        <Card>
          <EmptyState
            tone="error"
            icon={<AlertEmptyIcon />}
            title="Couldn't load the overview"
            description="Something went wrong on our end. Check your connection and try again."
            action={{ label: 'Try again', onClick: retryLoad }}
          />
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell {...shellProps}>
      <div className="pv-overview">
        <PageHeader
          title="Overview"
          description={summary}
          actions={
            <SegmentedControl label="Pool view" segments={segments} value={activeView} onChange={setView} />
          }
        />

        <Card label="Storage pool">
          <div className="pv-overview__figures">
            <div className="pv-overview__figure">
              <p className="pv-overview__figure-label">Total capacity</p>
              <p className="pv-overview__figure-value">{formatBytes(totalCapacity)}</p>
            </div>
            <div className="pv-overview__figure">
              <p className="pv-overview__figure-label">Used</p>
              <p className="pv-overview__figure-value">
                {formatBytes(totalUsed)}
                <span className="pv-overview__figure-aside">
                  {totalCapacity > 0 ? `${Math.round((totalUsed / totalCapacity) * 100)}%` : '—'}
                </span>
              </p>
            </div>
            <div className="pv-overview__figure">
              <p className="pv-overview__figure-label">Free</p>
              <p className="pv-overview__figure-value">{formatBytes(totalFree)}</p>
            </div>
            <div className="pv-overview__figure">
              <p className="pv-overview__figure-label">
                Promised to {members.length === 1 ? '1 member' : `${members.length} members`}
              </p>
              <p className="pv-overview__figure-value">{formatBytes(totalPromised)}</p>
            </div>
          </div>

          <div
            className="pv-pool-bar"
            role="img"
            aria-label={`Pool capacity: ${formatBytes(totalCapacity)} across ${accounts.length === 1 ? '1 account' : `${accounts.length} accounts`}`}
          >
            {readings.map(({ account, tone }) => (
              <div
                key={account.id}
                className={`pv-pool-bar__segment pv-pool-bar__segment--${tone}`}
                style={{ width: `${totalCapacity > 0 ? (account.totalBytes / totalCapacity) * 100 : 0}%` }}
              />
            ))}
          </div>

          <ul className="pv-pool-legend">
            {readings.map(({ account, tone, detail }) => (
              <li key={account.id} className="pv-pool-legend__item">
                <span className={`pv-pool-legend__swatch pv-pool-legend__swatch--${tone}`} aria-hidden="true" />
                <span className="pv-pool-legend__name">{account.googleEmail}</span>
                <span className={`pv-pool-legend__detail pv-pool-legend__detail--${tone}`}>{detail}</span>
              </li>
            ))}
          </ul>

          {/* Screens.md Screen 9 puts this with the pool's own figures, and it stays there whichever
              view is selected: over-allocation is a standing fact about the pool, not one of the
              things you go looking for. It is a caution, not a failure — §4.4 permits the household
              to promise more than it holds. The Allocation view breaks the same number down. */}
          {allocationState === 'over' && (
            <div className="pv-overview__over-allocated">
              <AttentionBanner tone="warning">
                {formatBytes(overAllocatedBy)} more has been promised to members than the pool provides. This is
                allowed, but members may meet a real limit sooner than their allowance suggests.
              </AttentionBanner>
            </div>
          )}

          {/* The warning tier — the half of warn-don't-block that was missing. Same place as the caution
              above, because it is the same fact one step earlier, and it names the threshold it is measuring
              against so the number is not a mystery: an admin who thinks 80% is fine can move it. */}
          {allocationState === 'warning' && (
            <div className="pv-overview__over-allocated">
              <AttentionBanner tone="warning">
                {promisedPercent}% of the pool has been promised to members
                {warnAtPercent !== null ? `, past the ${warnAtPercent}% you asked to be warned at` : ''}. Nothing is
                wrong yet — {formatBytes(Math.max(totalCapacity - totalPromised, 0))} is still unpromised — but the
                pool is filling up faster than it is growing.
              </AttentionBanner>
            </div>
          )}
        </Card>

        {activeView === 'problems' && attentionItems.length > 0 && (
          <section className="pv-overview__section">
            <SectionLabel>Needs attention</SectionLabel>
            <div className="pv-overview__attention">
              {attentionItems.map((item) => (
                <AttentionBanner
                  key={item.id}
                  tone={item.tone}
                  action={{ label: item.action.label, onClick: () => navigate(item.action.to) }}
                >
                  {item.message}
                </AttentionBanner>
              ))}
            </div>
          </section>
        )}

        {activeView === 'healthy' && (
          <section className="pv-overview__section">
            <SectionLabel>Healthy</SectionLabel>
            {healthyReadings.length === 0 ? (
              <Card>
                <EmptyState
                  tone="error"
                  icon={<AlertEmptyIcon />}
                  title="No account is fully healthy right now"
                  description="Every Drive in the pool is either full, unreachable or on its way out. Work through the problems view to get one back."
                />
              </Card>
            ) : (
              <Card>
                <ul className="pv-overview__healthy">
                  {healthyReadings.map(({ account, detail, usedRatio }) => (
                    <li key={account.id} className="pv-overview__healthy-row">
                      <div className="pv-overview__healthy-identity">
                        <p className="pv-overview__healthy-email">{account.googleEmail}</p>
                        <p className="pv-overview__healthy-detail">{detail}</p>
                      </div>
                      <div className="pv-overview__healthy-meter">
                        <Meter
                          value={usedRatio ?? 0}
                          tone="accent"
                          label={`Storage used on ${account.googleEmail}`}
                          readout={usedRatio === null ? '—' : `${Math.round(usedRatio * 100)}%`}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {attentionItems.length === 0 && (
              <Card>
                <EmptyState
                  icon={<ReassuringIcon />}
                  title="Everything looks healthy"
                  description="No accounts or files need attention right now."
                />
              </Card>
            )}
          </section>
        )}

        {activeView === 'allocation' && (
          <section className="pv-overview__section">
            <SectionLabel>Allocation</SectionLabel>
            {allocationState === 'over' ? (
              <AttentionBanner tone="warning" action={{ label: 'Manage members', onClick: () => navigate('/members') }}>
                An allowance is a promise, not a reservation, so nothing is broken and nothing is reserved — but every
                member below is measured against a pool that is {formatBytes(overAllocatedBy)} short of what has been
                promised.
              </AttentionBanner>
            ) : allocationState === 'warning' ? (
              <AttentionBanner tone="warning" action={{ label: 'Manage members', onClick: () => navigate('/members') }}>
                {formatBytes(totalPromised)} of the pool's {formatBytes(totalCapacity)} is promised —{' '}
                {promisedPercent}%
                {warnAtPercent !== null ? `, past your ${warnAtPercent}% threshold` : ''}. Still allowed, and still
                nothing reserved; this is the point at which the next allowance is worth thinking about.
              </AttentionBanner>
            ) : (
              <AttentionBanner tone="info">
                {formatBytes(totalPromised)} is promised to members, comfortably within the pool's{' '}
                {formatBytes(totalCapacity)} capacity. {formatBytes(totalCapacity - totalPromised)} is still unpromised.
              </AttentionBanner>
            )}

            {/* The gap between capacity and what the allocator can actually reach. Worth stating in this view
                and nowhere else: it is the difference between the promise arithmetic above (which is measured
                against total capacity, as an allowance always has been) and what an upload will really find —
                paused Drives and reserved headroom are both invisible in the first and decisive in the second. */}
            {poolReport && (
              <p className="pv-overview__allocation-note">
                Of that capacity, {formatBytes(poolReport.allocation.usableFreeBytes)} is free and reachable right now.
                The rest is either in use, held back as headroom ({formatBytes(poolReport.headroom.reservedBytes)}), or
                on a paused Drive
                {poolReport.headroom.pausedAccounts > 0
                  ? ` (${poolReport.headroom.pausedAccounts} of them).`
                  : ' — none are paused.'}
              </p>
            )}
            <Card>
              <ul className="pv-overview__allocation">
                {members.map((member) => (
                  <li key={member.id} className="pv-overview__allocation-row">
                    <span className="pv-overview__allocation-name">{member.displayName}</span>
                    <div className="pv-overview__allocation-meter">
                      <Meter
                        value={totalCapacity > 0 ? member.quotaBytes / totalCapacity : 0}
                        tone="accent"
                        label={`${member.displayName}'s share of the pool`}
                      />
                    </div>
                    <span className="pv-overview__allocation-value">{formatBytes(member.quotaBytes)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </section>
        )}

        <div className="pv-overview__summaries">
          <Card label="Members" footer={<CardFooterLink to="/members">Manage members</CardFooterLink>}>
            <p className="pv-overview__count">
              <strong>{members.length}</strong> {members.length === 1 ? 'member' : 'members'}
            </p>
            <ul className="pv-overview__list">
              {members.map((member) => (
                <li key={member.id} className="pv-overview__list-row">
                  <span className="pv-overview__list-name">{member.displayName}</span>
                  <span className="pv-overview__list-value">{formatBytes(member.quotaBytes)}</span>
                </li>
              ))}
            </ul>
            <div className="pv-overview__total">
              <span>Total promised</span>
              <span className="pv-overview__list-value">{formatBytes(totalPromised)}</span>
            </div>
          </Card>

          <Card label="Accounts" footer={<CardFooterLink to="/accounts">Manage accounts</CardFooterLink>}>
            <p className="pv-overview__count">
              <strong>{accounts.length}</strong> {accounts.length === 1 ? 'account' : 'accounts'}
            </p>
            <p className="pv-overview__tally pv-overview__tally--ok">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <circle cx="7" cy="7" r="5.6" stroke="currentColor" strokeWidth="1.3" />
                <path d="m4.6 7.2 1.7 1.7 3.2-3.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {healthyReadings.length} healthy
            </p>
            {needAttentionCount > 0 && (
              <p className="pv-overview__tally pv-overview__tally--warn">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M7 1.7 13 12.3H1L7 1.7Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                  <path d="M7 5.6v2.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                  <circle cx="7" cy="10.2" r="0.65" fill="currentColor" />
                </svg>
                {needAttentionCount} {needAttentionCount === 1 ? 'needs' : 'need'} attention
              </p>
            )}
            {departingCount > 0 && (
              <p className="pv-overview__tally pv-overview__tally--info">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M8.2 2.6h2.7v8.8H8.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                  <path d="M1.9 7h5.4M5.4 4.9 7.5 7 5.4 9.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {departingCount} leaving the pool
              </p>
            )}
            <ul className="pv-overview__meters">
              {readings.map(({ account, tone, usedRatio }) => (
                <li key={account.id}>
                  <Meter
                    value={usedRatio ?? 0}
                    tone={tone}
                    // A grey bar with a red dash: no reading to give, and that is the problem.
                    readoutTone={usedRatio === null ? 'danger' : tone}
                    label={`Storage used on ${account.googleEmail}`}
                    readout={usedRatio === null ? '—' : `${Math.round(usedRatio * 100)}%`}
                  />
                </li>
              ))}
            </ul>
          </Card>
        </div>

        {/* First-run setup checklist (ARCHITECTURE.md §9). Placed last, after the pool's own state and
            the two roll-up cards: this is about *deployment*, not about the household's day-to-day
            data, and an admin who has already finished setting up should not see it above the figures
            they actually came here for. */}
        {checklist && checklist.doneCount < checklist.total && (
          <SetupChecklistCard checklist={checklist} onToggleAttested={handleToggleAttested} />
        )}
      </div>
    </AppShell>
  );
}
