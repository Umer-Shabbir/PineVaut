import { useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Meter } from '@/components/Meter';
import { PageHeader } from '@/components/PageHeader';
import { SectionLabel } from '@/components/SectionLabel';
import { SegmentedControl } from '@/components/SegmentedControl';
import type { Segment } from '@/components/SegmentedControl';
import { SkeletonBlock } from '@/components/Skeleton';
import { StatusPill } from '@/components/StatusPill';
import type { StatusTone } from '@/components/StatusPill';
import { ToastStack } from '@/components/Toast';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes, formatRelativeTime } from '@/lib/format';
import { useToasts } from '@/lib/useToasts';
import * as auditApi from '@/api/audit';
import * as jobsApi from '@/api/jobs';
import * as reportsApi from '@/api/reports';
import type { AdminJob, JobAttentionCounts, JobStatusFilter } from '@/api/jobs';
import type { AuditPage } from '@/types/audit';
import type { StorageReport } from '@/types/reports';
import './Activity.css';

type ActivityView = 'jobs' | 'actions' | 'storage';

function AlertEmptyIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M20 7l15.5 27H4.5L20 7Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M20 17v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="29" r="1.2" fill="currentColor" />
    </svg>
  );
}

/** DESIGN.md §6.5: loading is a skeleton, never a blank page or plain "Loading…" text. Shaped like a
    `pv-job-list__row` so the layout doesn't jump when the real rows land. */
function JobRowSkeleton() {
  return (
    <li className="pv-job-list__row">
      <div className="pv-job-list__main">
        <SkeletonBlock width="220px" height="14px" />
        <SkeletonBlock width="160px" height="12px" className="pv-activity__skeleton-gap" />
      </div>
      <SkeletonBlock width="80px" height="22px" radius="var(--radius-full)" />
    </li>
  );
}

function QuietIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="20" cy="20" r="13" stroke="currentColor" strokeWidth="1.4" />
      <path d="M13 20h14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** A job's own words, so the queue reads in the household's language rather than in the queue's. */
const JOB_TYPE_LABEL: Record<string, string> = {
  upload: 'Storing a file',
  'chunk-cleanup': 'Clearing out old pieces',
  'node-copy': 'Copying a folder',
  'account-evacuation': 'Emptying a Drive',
  'pool-rebalance': 'Evening out the Drives',
};

const JOB_STATUS: Record<AdminJob['status'], { tone: StatusTone; label: string }> = {
  queued: { tone: 'neutral', label: 'Waiting' },
  active: { tone: 'info', label: 'Working' },
  completed: { tone: 'success', label: 'Done' },
  failed: { tone: 'danger', label: 'Failed' },
};

/**
 * The audit log's actions in the household's words.
 *
 * A lookup rather than prose composed from the parts, because the server sends the already-worded `detail`
 * sentence and this is only the heading over it. An action the server knows and this bundle does not falls
 * through to the raw value, which is the honest failure for a log — showing nothing would be worse.
 */
const AUDIT_LABEL: Record<string, string> = {
  'drive.linked': 'Added a Drive to the pool',
  'drive.renewed': 'Renewed a Drive’s permission',
  'drive.removal-started': 'Started removing a Drive',
  'drive.paused': 'Paused a Drive',
  'drive.resumed': 'Resumed a Drive',
  'drive.headroom-changed': 'Changed a Drive’s headroom',
  'pool.rebalance-started': 'Started evening out the Drives',
  'member.created': 'Added a member',
  'member.removed': 'Removed a member',
  'member.allowance-changed': 'Changed an allowance',
  'member.password-reset': 'Reset a password',
  'member.password-change-required': 'Asked for a new password',
  'member.suspended': 'Suspended a member',
  'member.reinstated': 'Reinstated a member',
  'member.read-only-on': 'Made a member read-only',
  'member.read-only-off': 'Lifted read-only',
  'member.limits-changed': 'Changed a member’s limits',
  'member.tree-transferred': 'Handed over a member’s files',
  'setting.changed': 'Changed a setting',
  'setting.reset': 'Reset a setting to its default',
  'maintenance.run': 'Ran maintenance by hand',
  'maintenance.drill-run': 'Ran a restore drill',
  'backup.downloaded': 'Downloaded a recovery file',
  'job.cancelled': 'Stopped a job',
  'job.retried': 'Started a job again',
};

/**
 * The admin's Activity screen — three readings of what the vault has been doing (Architecture.md §8,
 * Design.md §4.12, Screens.md).
 *
 * **Why one screen with three views rather than three screens.** They answer one question between them —
 * "what has been happening, and is any of it wrong" — and an admin arrives with that question rather than
 * with one of its three parts. Jobs is first because it is the only one that can be *acted* on.
 *
 * **What is deliberately absent: file names.** The queue view lists every member's uploads, and Screens.md
 * Screen 14 forbids the admin's interface from revealing what a member has stored — "not their names, not
 * their types, not their folder structure, not a count". The server does not send them (`listAllJobs`), so
 * an upload row says whose it is and how it is going, and nothing about the file. The audit log is a
 * different subject entirely: it records the admin's *own* actions, not a member's files.
 */
export default function Activity() {
  const { user } = useAuthOutletContext();
  const { toasts, showToast, dismissToast } = useToasts();

  const [view, setView] = useState<ActivityView>('jobs');
  const [statusFilter, setStatusFilter] = useState<JobStatusFilter | 'all'>('all');

  const [jobs, setJobs] = useState<AdminJob[]>([]);
  const [counts, setCounts] = useState<JobAttentionCounts | null>(null);
  const [auditPage, setAuditPage] = useState<AuditPage | null>(null);
  const [report, setReport] = useState<StorageReport | null>(null);
  const [reportDays, setReportDays] = useState(30);

  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [actingId, setActingId] = useState<string | null>(null);

  /**
   * Each view loads its own data, and only when it is shown. The three are unrelated queries and one of
   * them (the report) reads a year of samples — loading all three on arrival would make the screen slower
   * for every admin who only wanted the queue.
   */
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        if (view === 'jobs') {
          const result = await jobsApi.listAllJobs(statusFilter === 'all' ? undefined : statusFilter);
          if (cancelled) return;
          setJobs(result.jobs);
          setCounts(result.counts);
        } else if (view === 'actions') {
          const page = await auditApi.listAdminActions(100, 0);
          if (cancelled) return;
          setAuditPage(page);
        } else {
          const storage = await reportsApi.getStorageReport(reportDays);
          if (cancelled) return;
          setReport(storage);
        }
        if (!cancelled) setLoadState('loaded');
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [view, statusFilter, reportDays, reloadToken]);

  function reload() {
    setReloadToken((t) => t + 1);
  }

  function switchView(next: ActivityView) {
    setLoadState('loading');
    setView(next);
  }

  async function handleCancel(job: AdminJob) {
    setActingId(job.id);
    try {
      await jobsApi.cancelJob(job.id);
      showToast(
        job.type === 'account-evacuation'
          ? 'Stopped. The Drive stays in the pool — its departure was called off.'
          : 'Stopped. A pass already running finishes on its own.',
      );
      reload();
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setActingId(null);
    }
  }

  async function handleRetry(job: AdminJob) {
    setActingId(job.id);
    try {
      await jobsApi.retryJob(job.id);
      showToast('Started again, measuring the pool as it is now.');
      reload();
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setActingId(null);
    }
  }

  const viewSegments: Segment<ActivityView>[] = [
    {
      value: 'jobs',
      // The count is on the label because it is the reason to look: an admin who can see "2 failed" from
      // another view does not have to visit this one to find out whether they need to.
      label: counts && counts.failed > 0 ? `Jobs · ${counts.failed} failed` : 'Jobs',
    },
    { value: 'actions', label: 'Admin actions' },
    { value: 'storage', label: 'Storage report' },
  ];

  const statusSegments: Segment<JobStatusFilter | 'all'>[] = [
    { value: 'all', label: 'All' },
    { value: 'unfinished', label: 'Unfinished' },
    { value: 'failed', label: 'Failed' },
  ];

  const shellProps = {
    role: 'admin' as const,
    displayName: user.displayName,
    email: user.email,
    usedBytes: user.usedBytes,
    quotaBytes: user.quotaBytes,
    breadcrumbItems: [{ id: null, label: 'Activity' }],
    onNavigateBreadcrumb: () => {},
    onUploadClick: () => {},
    maintenanceMode: user.maintenanceMode,
  };

  return (
    <AppShell {...shellProps}>
      <div className="pv-activity">
        <PageHeader
          title="Activity"
          description="What the vault has been doing: work in the queue, the changes admins have made, and how storage has moved over time."
          actions={
            <SegmentedControl label="Activity view" segments={viewSegments} value={view} onChange={switchView} />
          }
        />

        {loadState === 'error' && (
          <Card>
            <EmptyState
              tone="error"
              icon={<AlertEmptyIcon />}
              title="Couldn't load this"
              description="Something went wrong on our end. Check your connection and try again."
              action={{
                label: 'Try again',
                onClick: () => {
                  setLoadState('loading');
                  reload();
                },
              }}
            />
          </Card>
        )}

        {loadState === 'loading' && (
          <Card>
            <ul className="pv-job-list">
              <JobRowSkeleton />
              <JobRowSkeleton />
              <JobRowSkeleton />
            </ul>
          </Card>
        )}

        {/* ── Jobs ─────────────────────────────────────────────────────── */}
        {loadState === 'loaded' && view === 'jobs' && (
          <section className="pv-activity__section">
            <div className="pv-activity__filter">
              <SegmentedControl
                label="Job status"
                segments={statusSegments}
                value={statusFilter}
                onChange={(next) => {
                  setLoadState('loading');
                  setStatusFilter(next);
                }}
              />
              {counts && (
                <p className="pv-activity__counts">
                  {counts.unfinished} unfinished · {counts.failed} failed
                  {counts.poolFailed > 0 ? ` (${counts.poolFailed} of them the pool's own work)` : ''}
                </p>
              )}
            </div>

            {jobs.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<QuietIcon />}
                  title={statusFilter === 'all' ? 'Nothing in the queue' : 'Nothing matches that'}
                  description={
                    statusFilter === 'all'
                      ? 'Uploads, folder copies and pool work will appear here while they run.'
                      : 'Try another filter — the queue may simply be quiet.'
                  }
                />
              </Card>
            ) : (
              <Card>
                <ul className="pv-job-list">
                  {jobs.map((job) => {
                    const status = JOB_STATUS[job.status];
                    return (
                      <li key={job.id} className="pv-job-list__row">
                        <div className="pv-job-list__main">
                          <p className="pv-job-list__title">
                            {JOB_TYPE_LABEL[job.type] ?? job.type}
                            {/* The subject when it is a Drive or the pool; the owner's name when it is
                                somebody's upload. Never both, because a job is only ever one of the two. */}
                            {job.subject !== null && <span className="pv-job-list__subject"> · {job.subject}</span>}
                            {job.subject === null && job.ownerName !== null && (
                              <span className="pv-job-list__subject"> · {job.ownerName}</span>
                            )}
                          </p>
                          {job.message !== null && <p className="pv-job-list__message">{job.message}</p>}
                          <p className="pv-job-list__time">
                            Started {formatRelativeTime(job.createdAt)}
                            {job.updatedAt !== job.createdAt && ` · last moved ${formatRelativeTime(job.updatedAt)}`}
                          </p>
                        </div>

                        <div className="pv-job-list__state">
                          <StatusPill tone={status.tone}>{status.label}</StatusPill>
                          {job.progress !== null && job.status === 'active' && (
                            <div className="pv-job-list__meter">
                              <Meter
                                value={job.progress / 100}
                                tone="accent"
                                size="sm"
                                label={`Progress of ${JOB_TYPE_LABEL[job.type] ?? job.type}`}
                                readout={`${job.progress}%`}
                              />
                            </div>
                          )}
                        </div>

                        <div className="pv-job-list__actions">
                          {job.canCancel && (
                            <Button
                              variant="ghost"
                              size="sm"
                              loading={actingId === job.id}
                              onClick={() => handleCancel(job)}
                            >
                              Stop
                            </Button>
                          )}
                          {job.canRetry && (
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={actingId === job.id}
                              onClick={() => handleRetry(job)}
                            >
                              Try again
                            </Button>
                          )}
                          {/* Says why instead of offering a button that would fail. A failed upload really
                              cannot be retried from here — the bytes only ever existed in the browser that
                              sent them — and a dead button would be a worse answer than the sentence. */}
                          {!job.canRetry && job.status === 'failed' && job.retryUnavailableReason !== null && (
                            <p className="pv-job-list__no-retry">{job.retryUnavailableReason}</p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
          </section>
        )}

        {/* ── Admin actions ────────────────────────────────────────────── */}
        {loadState === 'loaded' && view === 'actions' && auditPage && (
          <section className="pv-activity__section">
            <SectionLabel>
              {auditPage.total === 0
                ? 'Admin actions'
                : `Admin actions · showing ${auditPage.entries.length} of ${auditPage.total}`}
            </SectionLabel>

            {auditPage.entries.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<QuietIcon />}
                  title="No admin actions recorded yet"
                  description="Linking a Drive, changing an allowance, resetting a password or moving a household setting will all be recorded here."
                />
              </Card>
            ) : (
              <Card>
                <ul className="pv-audit-list">
                  {auditPage.entries.map((entry) => (
                    <li key={entry.id} className="pv-audit-list__row">
                      <div className="pv-audit-list__main">
                        <p className="pv-audit-list__action">
                          {AUDIT_LABEL[entry.action] ?? entry.action}
                          {entry.subject !== null && <span className="pv-audit-list__subject"> · {entry.subject}</span>}
                        </p>
                        {entry.detail !== null && <p className="pv-audit-list__detail">{entry.detail}</p>}
                      </div>
                      <div className="pv-audit-list__who">
                        {/* Null once the admin who did it has been removed, which reads as the truth rather
                            than as a gap: the action happened and the household no longer has that person. */}
                        <p className="pv-audit-list__actor">{entry.actorName ?? 'A former admin'}</p>
                        <p className="pv-audit-list__time">{formatRelativeTime(entry.occurredAt)}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </section>
        )}

        {/* ── Storage report ───────────────────────────────────────────── */}
        {loadState === 'loaded' && view === 'storage' && report && (
          <section className="pv-activity__section">
            <div className="pv-activity__filter">
              <SegmentedControl
                label="Report window"
                segments={[
                  { value: '7', label: '7 days' },
                  { value: '30', label: '30 days' },
                  { value: '365', label: 'A year' },
                ]}
                value={String(reportDays)}
                onChange={(next) => {
                  setLoadState('loading');
                  setReportDays(Number(next));
                }}
              />
            </div>

            <div className="pv-activity__stats">
              <div className="pv-activity__stat">
                <p className="pv-activity__stat-label">Uploads succeeded</p>
                <p className="pv-activity__stat-value">
                  {/* Null rather than 100% when nothing was attempted — a rate over zero attempts is not a
                      perfect score, and printing one would be the report inventing good news. */}
                  {report.uploads.successPercent === null ? '—' : `${report.uploads.successPercent}%`}
                </p>
                <p className="pv-activity__stat-aside">
                  {report.uploads.successPercent === null
                    ? 'Nothing was uploaded in this window.'
                    : `${report.uploads.done} done, ${report.uploads.failed} failed.`}
                </p>
              </div>
              <div className="pv-activity__stat">
                <p className="pv-activity__stat-label">Average time to write a copy</p>
                <p className="pv-activity__stat-value">
                  {report.averagePlacementMs === null ? '—' : `${report.averagePlacementMs} ms`}
                </p>
                <p className="pv-activity__stat-aside">
                  {report.placements === 0
                    ? 'No copies were written in this window.'
                    : `Across ${report.placements} copies, weighted by Drive.`}
                </p>
              </div>
              <div className="pv-activity__stat">
                <p className="pv-activity__stat-label">Redundancy now</p>
                <p className="pv-activity__stat-value">
                  {report.redundancy.length === 0
                    ? '—'
                    : `${report.redundancy[report.redundancy.length - 1].underReplicatedFiles} thin`}
                </p>
                <p className="pv-activity__stat-aside">
                  {report.redundancy.length === 0
                    ? 'No samples have been taken yet.'
                    : `${report.redundancy[report.redundancy.length - 1].unrecoverableFiles} unrecoverable, from ${report.redundancy.length} samples.`}
                </p>
              </div>
            </div>

            {report.drives.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<QuietIcon />}
                  title="No samples in this window"
                  description="Storage is sampled by the scheduled housekeeping. If it has never run, there is nothing to chart yet — check maintenance on the Settings page."
                />
              </Card>
            ) : (
              <Card label="By Drive">
                <ul className="pv-drive-series">
                  {report.drives.map((drive) => {
                    const latest = drive.points[drive.points.length - 1];
                    const first = drive.points[0];
                    // The change over the window, from the two ends of the series. Not a trend line: three
                    // sparklines on an admin page would be decoration, where "grew by 4 GB" is a fact.
                    const grewBy = latest.storedBytes - first.storedBytes;
                    return (
                      <li key={drive.googleAccountId} className="pv-drive-series__row">
                        <div className="pv-drive-series__identity">
                          <p className="pv-drive-series__email">{drive.googleEmail}</p>
                          <p className="pv-drive-series__figures">
                            PineVault holds {formatBytes(latest.storedBytes)} here
                            {grewBy === 0
                              ? ', unchanged over this window'
                              : grewBy > 0
                                ? `, up ${formatBytes(grewBy)}`
                                : `, down ${formatBytes(-grewBy)}`}
                            {drive.averagePlacementMs !== null &&
                              ` · ${drive.averagePlacementMs} ms per copy across ${drive.placements}`}
                          </p>
                        </div>
                        <div className="pv-drive-series__meter">
                          <Meter
                            value={latest.totalBytes > 0 ? latest.usedBytes / latest.totalBytes : 0}
                            tone={latest.usedBytes / Math.max(latest.totalBytes, 1) >= 0.9 ? 'warning' : 'accent'}
                            size="sm"
                            label={`Storage used on ${drive.googleEmail}`}
                            readout={
                              latest.totalBytes > 0
                                ? `${Math.round((latest.usedBytes / latest.totalBytes) * 100)}%`
                                : '—'
                            }
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
          </section>
        )}
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
