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
import { useAuthOutletContext } from '@/lib/authContext';
import { formatBytes, formatRelativeTime } from '@/lib/format';
import * as membersApi from '@/api/members';
import * as accountsApi from '@/api/accounts';
import * as settingsApi from '@/api/settings';
import type { HouseholdMember } from '@/types/members';
import type { PoolAccount, PoolHealth } from '@/types/accounts';
import type { MaintenanceStatus } from '@/types/settings';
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
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [view, setView] = useState<PoolView | null>(null);

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [memberRows, accountRows, health, maintenanceStatus] = await Promise.all([
          membersApi.listMembers(),
          accountsApi.listAccounts(),
          accountsApi.getPoolHealth(),
          // Deliberately not allowed to take the screen down with it. Everything else here is the
          // pool's own state; this is a report *about* the upkeep, and a page that fails to load
          // because maintenance reporting is unavailable would be a worse failure than the one it is
          // there to surface.
          settingsApi.getMaintenanceStatus().catch(() => null),
        ]);
        if (cancelled) return;
        setMembers(memberRows);
        setAccounts(accountRows);
        setPoolHealth(health);
        setMaintenance(maintenanceStatus);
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

  const totalCapacity = accounts.reduce((sum, a) => sum + a.totalBytes, 0);
  const totalUsed = accounts.reduce((sum, a) => sum + a.usedBytes, 0);
  const totalFree = Math.max(totalCapacity - totalUsed, 0);
  const totalPromised = members.reduce((sum, m) => sum + m.quotaBytes, 0);
  const overAllocatedBy = totalPromised - totalCapacity;
  const isOverAllocated = overAllocatedBy > 0;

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
        if (usedRatio >= 0.9) {
          return {
            account,
            tone: 'warning',
            detail: `${formatBytes(freeBytes)} free — ${Math.round(usedRatio * 100)}% full`,
            usedRatio,
          };
        }
        return { account, tone: 'accent', detail: `${formatBytes(freeBytes)} free`, usedRatio };
      }),
    [accounts],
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
      } else if (usedRatio !== null && usedRatio >= 0.9) {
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
    if (thinFiles > 0) {
      redundancyIssues.push({
        id: 'under-replicated',
        tone: 'warning',
        message: `${pluralFiles(thinFiles)} exist in only one copy. If the account holding them becomes unavailable, those files cannot be recovered.`,
        action: { label: 'Review files', to: '/accounts' },
      });
    }

    return [...pipelineIssues, ...accountIssues, ...capacityIssues, ...redundancyIssues];
  }, [readings, poolHealth, maintenance]);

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
    { value: 'allocation', label: isOverAllocated ? 'Over-allocated' : 'Allocation' },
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
          {isOverAllocated && (
            <div className="pv-overview__over-allocated">
              <AttentionBanner tone="warning">
                {formatBytes(overAllocatedBy)} more has been promised to members than the pool provides. This is
                allowed, but members may meet a real limit sooner than their allowance suggests.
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
            {isOverAllocated ? (
              <AttentionBanner tone="warning" action={{ label: 'Manage members', onClick: () => navigate('/members') }}>
                An allowance is a promise, not a reservation, so nothing is broken and nothing is reserved — but every
                member below is measured against a pool that is {formatBytes(overAllocatedBy)} short of what has been
                promised.
              </AttentionBanner>
            ) : (
              <AttentionBanner tone="info">
                {formatBytes(totalPromised)} is promised to members, comfortably within the pool's{' '}
                {formatBytes(totalCapacity)} capacity. {formatBytes(totalCapacity - totalPromised)} is still unpromised.
              </AttentionBanner>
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
      </div>
    </AppShell>
  );
}
