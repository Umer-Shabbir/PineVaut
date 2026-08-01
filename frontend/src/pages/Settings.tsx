import { useEffect, useMemo, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { AttentionBanner } from '@/components/AttentionBanner';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { Input } from '@/components/Input';
import { PageHeader } from '@/components/PageHeader';
import { Select } from '@/components/Select';
import { SkeletonBlock } from '@/components/Skeleton';
import { StatusPill } from '@/components/StatusPill';
import { ToastStack } from '@/components/Toast';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { formatRelativeTime } from '@/lib/format';
import { describeValue, scaleOptions, toBaseUnits, toEditable } from '@/lib/settingUnits';
import { useToasts } from '@/lib/useToasts';
import * as settingsApi from '@/api/settings';
import type { MaintenanceStatus, MaintenanceTask, Setting, SettingGroup } from '@/types/settings';
import './Settings.css';

/**
 * The cards, in the order an admin works down them: the guarantee that matters most first, then the
 * things members feel, then the operational machinery.
 *
 * Each group's description says what the whole card is *for*, so a field's own help text can stay one
 * sentence about that field rather than re-explaining its neighbourhood.
 */
const GROUPS: { id: SettingGroup; title: string; description: string }[] = [
  {
    id: 'redundancy',
    title: 'Redundancy',
    description:
      'How many Drives have to be holding a file before it counts as safely stored — the promise the whole pool is built on, and the one setting here worth thinking twice about — plus when the Overview should warn you that a Drive or a file is heading toward trouble.',
  },
  {
    id: 'uploads',
    title: 'Uploads and deleted files',
    description: 'How files arrive, and how long they stay recoverable after somebody deletes them.',
  },
  {
    id: 'members',
    title: 'Members',
    description:
      'Whether someone can sign themselves up, what they start with if they do, and where a member is warned as their own allowance fills. None of this affects anyone who already has an account.',
  },
  {
    id: 'security',
    title: 'Sign-in',
    description: 'How hard a password can be guessed at before PineVault starts refusing.',
  },
  {
    id: 'maintenance',
    title: 'Maintenance',
    description:
      'How the background upkeep behaves, and when its silence should be treated as a problem.',
  },
];

const TASK_LABELS: Record<MaintenanceTask, string> = {
  'rebuild-scan': 'Rebuild missing copies',
  'token-check': 'Check Drive permissions',
  'eol-lifecycle': 'Empty Drives nearing end of life',
  'reservation-sweep': 'Clear abandoned uploads',
  'trash-purge': 'Empty expired trash',
  'metadata-backup': 'Prepare the recovery file',
  'integrity-scan': 'Verify stored copies',
  'token-rewrap': 'Re-key stored credentials',
};

function AlertEmptyIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M20 7l15.5 27H4.5L20 7Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M20 17v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="29" r="1.2" fill="currentColor" />
    </svg>
  );
}

/** DESIGN.md §6.5: loading is a skeleton, never a blank page. Shaped like `SettingField` so the
    layout doesn't jump when the real fields land. */
function SettingFieldSkeleton() {
  return (
    <div className="pv-setting">
      <div className="pv-setting__head">
        <SkeletonBlock width="160px" height="13px" />
      </div>
      <SkeletonBlock width="70%" height="12px" />
      <div className="pv-setting__controls">
        <SkeletonBlock width="120px" height="36px" radius="var(--radius-control)" />
        <SkeletonBlock width="72px" height="36px" radius="var(--radius-control)" />
      </div>
    </div>
  );
}

function SettingsCardSkeleton() {
  return (
    <Card>
      <SkeletonBlock width="50%" height="12px" />
      <div className="pv-settings__fields">
        <SettingFieldSkeleton />
        <SettingFieldSkeleton />
      </div>
    </Card>
  );
}

/** A field's live state: what the admin has typed, before it is saved. */
interface Draft {
  amount: string;
  scale: string;
}

interface FieldProps {
  setting: Setting;
  draft: Draft;
  saving: boolean;
  onChange: (draft: Draft) => void;
  onSave: () => void;
  onReset: () => void;
}

function SettingField({ setting, draft, saving, onChange, onSave, onReset }: FieldProps) {
  const scales = scaleOptions(setting.unit);
  const current = toEditable(setting.unit, setting.value);
  const dirty = draft.amount !== String(current.amount) || draft.scale !== current.scale;

  const parsed = Number(draft.amount);
  const asBase = Number.isFinite(parsed) ? toBaseUnits(parsed, draft.scale, setting.unit) : NaN;
  // Validated here as well as on the server, and the server is the one that decides — this only saves
  // the admin a round trip to be told a number they can already see is out of range.
  const outOfRange = !Number.isFinite(asBase) || asBase < setting.min || asBase > setting.max;

  return (
    <div className="pv-setting">
      <div className="pv-setting__head">
        <span className="pv-setting__label">{setting.label}</span>
        {setting.isDefault ? (
          <StatusPill tone="neutral">Default</StatusPill>
        ) : (
          <button type="button" className="pv-setting__reset" onClick={onReset} disabled={saving}>
            Back to default ({describeValue(setting.unit, setting.default)})
          </button>
        )}
      </div>

      <p className="pv-setting__help">{setting.help}</p>
      {setting.appliesToNewWorkOnly && (
        <p className="pv-setting__note">Applies to new files only — nothing already stored changes.</p>
      )}

      <div className="pv-setting__controls">
        <Input
          label={setting.label}
          type="number"
          inputMode="numeric"
          value={draft.amount}
          onChange={(event) => onChange({ ...draft, amount: event.target.value })}
          error={dirty && outOfRange ? `Choose a value between ${describeValue(setting.unit, setting.min)} and ${describeValue(setting.unit, setting.max)}.` : undefined}
          className="pv-setting__amount"
        />
        {scales.length > 0 && (
          <Select
            label="Unit"
            options={scales.map((scale) => ({ value: scale, label: scale }))}
            value={draft.scale}
            onChange={(event) => onChange({ ...draft, scale: event.target.value })}
            className="pv-setting__scale"
          />
        )}
        {scales.length === 0 && draft.scale && <span className="pv-setting__suffix">{draft.scale}</span>}
        <Button variant="secondary" onClick={onSave} disabled={!dirty || outOfRange || saving}>
          Save
        </Button>
      </div>
    </div>
  );
}

/**
 * The admin's Settings screen — the surface this product did not have (ARCHITECTURE.md §11,
 * DESIGN.md §4.6).
 *
 * Every tunable in the system used to be a constant in a source file or an environment variable: the
 * replica count, the chunk size, how long an abandoned upload holds a member's quota, what a new
 * member starts with, how hard the Drive client retries, how fast a password can be guessed at. The
 * admin's only levers were per-member quota and four account actions. This is where they live now.
 *
 * It also carries the maintenance report, and that pairing is deliberate rather than tidy-minded: the
 * settings on the Maintenance card are about work this screen is also the only place you can see
 * happening. The Overview raises the alarm; this explains it.
 *
 * Fields save one at a time rather than behind a form-wide Save. These are independent policies with
 * independent consequences, and a single Save button over eight of them makes changing the replica
 * count feel like the same act as changing the trash window.
 */
export default function Settings() {
  const { user } = useAuthOutletContext();
  const { toasts, showToast, dismissToast } = useToasts();

  const [settings, setSettings] = useState<Setting[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceStatus | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  /** Which task's Run now is in flight — `all` for the whole pass. */
  const [runningTask, setRunningTask] = useState<string | null>(null);
  const [drillConfirmOpen, setDrillConfirmOpen] = useState(false);
  const [drillStarting, setDrillStarting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [rows, status] = await Promise.all([
          settingsApi.listSettings(),
          settingsApi.getMaintenanceStatus(),
        ]);
        if (cancelled) return;
        setSettings(rows);
        setMaintenance(status);
        setDrafts(draftsFrom(rows));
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

  function draftsFrom(rows: Setting[]): Record<string, Draft> {
    const next: Record<string, Draft> = {};
    for (const row of rows) {
      const editable = toEditable(row.unit, row.value);
      next[row.key] = { amount: String(editable.amount), scale: editable.scale };
    }
    return next;
  }

  function applyResult(rows: Setting[], message: string) {
    setSettings(rows);
    setDrafts(draftsFrom(rows));
    showToast(message);
  }

  async function save(setting: Setting) {
    const draft = drafts[setting.key];
    if (!draft) return;
    setSavingKey(setting.key);
    try {
      const value = toBaseUnits(Number(draft.amount), draft.scale, setting.unit);
      applyResult(await settingsApi.updateSettings({ [setting.key]: value }), `${setting.label} saved.`);
    } catch (err) {
      // The server refuses rather than clamping, so on a failure the field must go back to what is
      // really in force — otherwise the screen keeps showing a number nothing is using.
      setDrafts(draftsFrom(settings));
      showToast(errorMessage(err), 'danger');
    } finally {
      setSavingKey(null);
    }
  }

  /**
   * Queues a task and then re-reads the report twice, a few seconds apart.
   *
   * The queue polls every 30 seconds (`backend/src/jobs/queue.ts`), so a single immediate re-read would
   * always show the old row and read as "nothing happened". Two delayed reads cover the common case without
   * a polling loop that keeps running after the admin has moved on — and the card carries a Refresh button
   * for when they do not.
   */
  async function runTask(task?: string) {
    setRunningTask(task ?? 'all');
    try {
      const queued = await settingsApi.runMaintenanceTask(task);
      showToast(
        queued.length === 1
          ? 'Queued — it will run within a minute.'
          : `Queued ${queued.length} checks — they will run within a minute.`,
      );
      window.setTimeout(() => setReloadToken((t) => t + 1), 6_000);
      window.setTimeout(() => setReloadToken((t) => t + 1), 35_000);
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setRunningTask(null);
    }
  }

  async function startDrill() {
    setDrillStarting(true);
    try {
      await settingsApi.startRestoreDrill();
      setDrillConfirmOpen(false);
      showToast('Restore drill started. It takes a minute or two.');
      window.setTimeout(() => setReloadToken((t) => t + 1), 10_000);
      window.setTimeout(() => setReloadToken((t) => t + 1), 45_000);
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setDrillStarting(false);
    }
  }

  async function reset(setting: Setting) {
    setSavingKey(setting.key);
    try {
      applyResult(await settingsApi.resetSetting(setting.key), `${setting.label} is back to its default.`);
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setSavingKey(null);
    }
  }

  const byGroup = useMemo(() => {
    const map = new Map<SettingGroup, Setting[]>();
    for (const setting of settings) {
      map.set(setting.group, [...(map.get(setting.group) ?? []), setting]);
    }
    return map;
  }, [settings]);

  const shellProps = {
    role: 'admin' as const,
    displayName: user.displayName,
    email: user.email,
    usedBytes: user.usedBytes,
    quotaBytes: user.quotaBytes,
    breadcrumbItems: [{ id: null, label: 'Settings' }],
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
            title="Couldn't load settings"
            description="Something went wrong on our end. Check your connection and try again."
            action={{
              label: 'Try again',
              onClick: () => {
                setLoadState('loading');
                setReloadToken((t) => t + 1);
              },
            }}
          />
        </Card>
      </AppShell>
    );
  }

  if (loadState === 'loading') {
    return (
      <AppShell {...shellProps}>
        <div className="pv-settings">
          <PageHeader
            title="Settings"
            description="Household-wide policy. Every change here applies to everyone, and takes effect without a restart."
          />
          <SettingsCardSkeleton />
          <SettingsCardSkeleton />
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell {...shellProps}>
      <div className="pv-settings">
        <PageHeader
          title="Settings"
          description="Household-wide policy. Every change here applies to everyone, and takes effect without a restart."
        />

        {maintenance && (
          <>
            <MaintenanceCard
              status={maintenance}
              busyTask={runningTask}
              onRun={(task) => void runTask(task)}
            />
            <RecoveryCard status={maintenance} />
            <DrillCard
              status={maintenance.drill}
              starting={drillStarting}
              onStart={() => setDrillConfirmOpen(true)}
            />
          </>
        )}

        {GROUPS.map((group) => {
          const rows = byGroup.get(group.id) ?? [];
          if (rows.length === 0) return null;
          return (
            <Card key={group.id} label={group.title}>
              <p className="pv-settings__group-description">{group.description}</p>
              <div className="pv-settings__fields">
                {rows.map((setting) => (
                  <SettingField
                    key={setting.key}
                    setting={setting}
                    draft={drafts[setting.key] ?? { amount: String(setting.value), scale: '' }}
                    saving={savingKey === setting.key}
                    onChange={(draft) => setDrafts((prev) => ({ ...prev, [setting.key]: draft }))}
                    onSave={() => void save(setting)}
                    onReset={() => void reset(setting)}
                  />
                ))}
              </div>
            </Card>
          );
        })}
      </div>

      {/* Confirmed rather than immediate, and it states exactly what it will do to the real Drives
          (DESIGN.md §5 "safe by default"). Deliberately *not* `ConfirmDialog`: that one is danger-tinted
          with a destructive button, and this destroys nothing of anybody's — overstating it would teach an
          admin to hesitate over the one action this product wants them to repeat. */}
      <Dialog open={drillConfirmOpen} onClose={() => setDrillConfirmOpen(false)} labelledBy="pv-drill-title">
        <h2 className="pv-dialog__title" id="pv-drill-title">
          Run a restore drill?
        </h2>
        <p className="pv-dialog__description">
          PineVault will store a small test file of its own on the pooled Drives, delete one of its copies at
          Google for real, check that the loss is noticed and rebuilt, read it back and compare it byte for
          byte, then remove it. Nothing of yours is touched. It takes a minute or two and uses a little of
          each Drive's bandwidth.
        </p>
        <div className="pv-dialog__footer">
          <Button variant="secondary" size="sm" onClick={() => setDrillConfirmOpen(false)} disabled={drillStarting}>
            Cancel
          </Button>
          <Button size="sm" loading={drillStarting} onClick={() => void startDrill()}>
            Run the drill
          </Button>
        </div>
      </Dialog>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}

/**
 * What maintenance last did, and whether it is running at all (ARCHITECTURE.md §8).
 *
 * The banner at the top is the whole reason this exists. ARCHITECTURE.md §9 says the cron pinger is
 * optional and "nothing breaks if the pinger is never set up; the maintenance simply never runs" —
 * which was true, and left a pool that had silently stopped repairing itself indistinguishable from a
 * healthy one. Silence now says so, in the same words whether the scheduler was never set up or
 * stopped working last month.
 */
function MaintenanceCard({
  status,
  busyTask,
  onRun,
}: {
  status: MaintenanceStatus;
  busyTask: string | null;
  onRun: (task?: string) => void;
}) {
  return (
    <Card
      label="Maintenance"
      aside={
        <div className="pv-maintenance__card-actions">
          {status.stale ? (
            <StatusPill tone="warning">Not running</StatusPill>
          ) : (
            <StatusPill tone="success">Running</StatusPill>
          )}
          {/* "Run everything now" is what turns the report from a diagnosis into something an admin can
              act on: after linking a Drive or changing the replica count, this is how they see the effect
              without waiting out the scheduler they may not have set up yet (ARCHITECTURE.md §9). */}
          <Button
            variant="secondary"
            size="sm"
            loading={busyTask === 'all'}
            disabled={busyTask !== null}
            onClick={() => onRun()}
          >
            Run everything now
          </Button>
        </div>
      }
    >
      {status.stale && (
        <div className="pv-settings__banner">
          <AttentionBanner tone="warning">
            {status.neverRun
              ? 'The scheduled upkeep has never run. Nothing is broken, but missing copies are not being rebuilt, lapsed Drive permissions are not being noticed, and deleted files are never cleared. It needs an external scheduler calling the housekeeping endpoint every few minutes — see the deployment notes.'
              : `The scheduled upkeep last reported in ${formatRelativeTime(status.lastActivityAt ?? '')}, longer than the ${describeValue('minutes', status.staleAfterMinutes)} allowed below. Check that the external scheduler is still calling the housekeeping endpoint.`}
          </AttentionBanner>
        </div>
      )}

      {status.rotation.inProgress && (
        <div className="pv-settings__banner">
          <AttentionBanner tone="info">
            Re-keying is in progress, moving stored credentials onto key <code>{status.rotation.activeKeyId}</code>:{' '}
            {[
              status.rotation.accountsOnOldKeys > 0
                ? `${status.rotation.accountsOnOldKeys} Drive credential${status.rotation.accountsOnOldKeys === 1 ? '' : 's'}`
                : null,
              status.rotation.userKeysOnOldKeys > 0
                ? `${status.rotation.userKeysOnOldKeys} member data key${status.rotation.userKeysOnOldKeys === 1 ? '' : 's'}`
                : null,
            ]
              .filter(Boolean)
              .join(' and ')}
            . Nothing is unreadable while this runs — no file content is touched, only how these two secrets
            are sealed. Keep the previous key in the server settings until it reaches zero.
          </AttentionBanner>
        </div>
      )}

      <ul className="pv-maintenance">
        {status.tasks.map((task) => {
          const tone =
            task.lastOutcome === 'failed'
              ? 'danger'
              : task.lastOutcome === 'partial'
                ? 'warning'
                : task.lastOutcome === 'ok'
                  ? 'success'
                  : 'neutral';
          return (
            <li key={task.task} className="pv-maintenance__row">
              <div className="pv-maintenance__identity">
                <span className="pv-maintenance__name">{TASK_LABELS[task.task]}</span>
                <span className="pv-maintenance__summary">
                  {task.lastRunUnfinished
                    ? 'Started and never finished — the server was probably stopped part-way.'
                    : (task.lastSummary ?? 'Has never run.')}
                </span>
              </div>
              <div className="pv-maintenance__state">
                {/* Never colour alone (DESIGN.md §6.6): the pill carries the word too. */}
                <StatusPill tone={tone}>
                  {task.lastOutcome === 'failed'
                    ? 'Failed'
                    : task.lastOutcome === 'partial'
                      ? 'Left work'
                      : task.lastOutcome === 'ok'
                        ? 'Done'
                        : 'Never run'}
                </StatusPill>
                <span className="pv-maintenance__when">
                  {task.lastRunAt ? formatRelativeTime(task.lastRunAt) : '—'}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={busyTask === task.task}
                  disabled={busyTask !== null}
                  onClick={() => onRun(task.task)}
                >
                  Run now
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/**
 * The recovery file (ARCHITECTURE.md §6 "Backing up the other half of the key", §9 "Restoring from a
 * metadata backup").
 *
 * This card exists because of the single most consequential sentence in the architecture: losing the
 * database loses every file *even with the master key safely backed up*, since each chunk's IV and salt live
 * in `chunks`. Until now the entire strategy for that was a line in the deployment notes telling a human to
 * back the database up. So the card states what is at stake in rows an admin recognises, and gives them the
 * file.
 *
 * The pool-copy line is deliberately worded as a trade rather than a feature. Keeping copies on the Drives
 * means the vault can be rebuilt from the Drives and the key alone — and it also means the key plus access
 * to one Drive is enough to read everything, which is not true when it is off. That is the household's
 * decision to make knowingly, so it says both halves.
 */
function RecoveryCard({ status }: { status: MaintenanceStatus }) {
  const { backup } = status;
  return (
    <Card
      label="Recovery file"
      aside={
        backup.poolCopies > 0 ? (
          <StatusPill tone="success">Kept in the pool</StatusPill>
        ) : (
          <StatusPill tone="neutral">Download only</StatusPill>
        )
      }
    >
      <p className="pv-settings__group-description">
        Your files are encrypted on the pooled Drives, and the only record of how to read them back is this
        app's database — {backup.chunks.toLocaleString()} pieces of {backup.nodes.toLocaleString()} files, in{' '}
        {backup.copies.toLocaleString()} copies. Losing that database loses every file even if your master
        key is safe. This is the file that prevents it.
      </p>
      <p className="pv-settings__group-description">
        {backup.poolCopies > 0
          ? `A copy is kept on each pooled Drive (${backup.poolCopies} at a time), so the vault can be rebuilt from the Drives and your master key alone. That also means your master key plus access to one Drive is enough to read everything — set "Backup copies kept in the pool" to zero below if you would rather it only ever existed where you put it.`
          : 'It is not kept anywhere but here. Download it and store it wherever you keep your master key — the same place, since either one alone is useless.'}
      </p>
      <div className="pv-settings__actions">
        {/* A navigation rather than a fetch: the response is an attachment, so the browser saves it under
            the server's own dated filename and the bytes never pass through JavaScript — which also means
            the whole index of the vault is never held in a page's memory. */}
        <Button variant="secondary" onClick={() => window.location.assign(settingsApi.metadataBackupUrl())}>
          Download the recovery file
        </Button>
      </div>
    </Card>
  );
}

/**
 * The restore drill (ARCHITECTURE.md §7 "test restore before trusting anything irreplaceable", §9 step 9).
 *
 * §7's instruction has been in the docs since the beginning, and what satisfied it was a procedure somebody
 * ran once by hand on 2026-07-27 — on a pool that has changed since. This is that procedure as a button, so
 * "we tested restore" can be a date on this screen rather than a memory.
 */
function DrillCard({
  status,
  starting,
  onStart,
}: {
  status: MaintenanceStatus['drill'];
  starting: boolean;
  onStart: () => void;
}) {
  const tone =
    status.running || status.outcome === null
      ? 'neutral'
      : status.outcome === 'ok'
        ? 'success'
        : status.outcome === 'partial'
          ? 'warning'
          : 'danger';

  const label = status.running
    ? 'Running'
    : status.outcome === 'ok'
      ? 'Passed'
      : status.outcome === 'partial'
        ? 'Found a problem'
        : status.outcome === 'failed'
          ? 'Could not finish'
          : 'Never run';

  return (
    <Card label="Restore drill" aside={<StatusPill tone={tone}>{label}</StatusPill>}>
      <p className="pv-settings__group-description">
        Proves the whole recovery path still works, end to end, on your real Drives: PineVault stores a small
        test file of its own, destroys one of its copies at Google, checks the loss is noticed and rebuilt,
        reads it back byte for byte, and cleans up after itself. None of your files are involved.
      </p>
      <p className="pv-maintenance__summary">
        {status.running
          ? 'Running now — this takes a minute or two.'
          : (status.summary ?? 'This has never been run. Backups and copies are worth exactly what a restore proves.')}
        {status.lastRunAt && !status.running ? ` (${formatRelativeTime(status.lastRunAt)})` : ''}
      </p>
      <div className="pv-settings__actions">
        <Button variant="secondary" loading={starting} disabled={status.running || starting} onClick={onStart}>
          {status.lastRunAt ? 'Run it again' : 'Run the drill'}
        </Button>
      </div>
    </Card>
  );
}
