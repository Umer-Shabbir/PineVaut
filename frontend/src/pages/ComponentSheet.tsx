import type { ReactNode } from 'react';
import { AttentionBanner } from '@/components/AttentionBanner';
import { Button } from '@/components/Button';
import { Card, CardFooterLink } from '@/components/Card';
import { IconButton } from '@/components/IconButton';
import { Logo } from '@/components/Logo';
import { Meter } from '@/components/Meter';
import { PageHeader } from '@/components/PageHeader';
import { SegmentedControl } from '@/components/SegmentedControl';
import { Input } from '@/components/Input';
import { PasswordInput } from '@/components/PasswordInput';
import { Select } from '@/components/Select';
import { Textarea } from '@/components/Textarea';
import { Checkbox } from '@/components/Checkbox';
import { Radio } from '@/components/Radio';
import { Switch } from '@/components/Switch';
import { StatusPill } from '@/components/StatusPill';
import type { StatusTone } from '@/components/StatusPill';
import { QuotaBar } from '@/components/QuotaBar';
import { FileTable, FileTableSkeleton } from '@/components/FileTable';
import { FileGrid, FileGridSkeleton } from '@/components/FileGrid';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { UploadTray } from '@/components/UploadTray';
import { Breadcrumb } from '@/components/Breadcrumb';
import { EmptyState } from '@/components/EmptyState';
import { SkeletonBlock } from '@/components/Skeleton';
import { useTheme } from '@/lib/preferences';
import type { FileNode, SortDirection, SortField } from '@/types/files';
import type { UploadItem } from '@/types/upload';
import '@/components/VersionsDialog.css';
import '@/components/PreviewOverlay.css';
import '@/pages/Search.css';
// The preference field's styles live with the one page that uses it, so the sheet has to pull them in the same
// way it does for the two patterns it borrows from Search and the dialogs.
import '@/pages/Preferences.css';
import './ComponentSheet.css';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';
type ButtonSize = 'sm' | 'md';

const BUTTON_VARIANTS: { variant: ButtonVariant; label: string }[] = [
  { variant: 'primary', label: 'Save changes' },
  { variant: 'secondary', label: 'Cancel' },
  { variant: 'ghost', label: 'Dismiss' },
  { variant: 'destructive', label: 'Delete' },
];

const BUTTON_STATES: {
  key: string;
  label: string;
  force?: 'hover' | 'focus' | 'press';
  disabled?: boolean;
  loading?: boolean;
}[] = [
  { key: 'rest', label: 'Rest' },
  { key: 'hover', label: 'Hovered', force: 'hover' },
  { key: 'focus', label: 'Keyboard focus', force: 'focus' },
  { key: 'press', label: 'Pressed', force: 'press' },
  { key: 'disabled', label: 'Disabled', disabled: true },
  { key: 'loading', label: 'Mid-action', loading: true },
];

const BUTTON_SIZES: { size: ButtonSize; label: string }[] = [
  { size: 'sm', label: '32px — size="sm"' },
  { size: 'md', label: '36px — size="md"' },
];

function ButtonMatrix() {
  return (
    <div className="pv-sheet__stack">
      {BUTTON_SIZES.map(({ size, label }) => (
        <div key={size} className="pv-sheet__table-wrap">
          <p className="pv-sheet__subheading">{label}</p>
          <table className="pv-sheet__table">
            <thead>
              <tr>
                <th scope="col">Variant</th>
                {BUTTON_STATES.map((state) => (
                  <th scope="col" key={state.key}>
                    {state.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {BUTTON_VARIANTS.map(({ variant, label: buttonLabel }) => (
                <tr key={variant}>
                  <th scope="row">
                    <code>variant=&quot;{variant}&quot;</code>
                  </th>
                  {BUTTON_STATES.map((state) => (
                    <td key={state.key}>
                      <div className="pv-sheet__force" data-force={state.force}>
                        <Button variant={variant} size={size} disabled={state.disabled} loading={state.loading}>
                          {buttonLabel}
                        </Button>
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

function FieldDemo({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="pv-sheet__field-demo">
      <p className="pv-sheet__demo-caption">{caption}</p>
      {children}
    </div>
  );
}

function FieldKindSection({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="pv-sheet__field-kind">
      <p className="pv-sheet__component-name">
        <code>{name}</code>
      </p>
      <div className="pv-sheet__field-row">{children}</div>
    </div>
  );
}

function FieldsSection() {
  return (
    <div className="pv-sheet__stack">
      <FieldKindSection name="<Input />">
        <FieldDemo caption="Rest">
          <Input label="Email" placeholder="you@example.com" />
        </FieldDemo>
        <FieldDemo caption="Focused">
          <div className="pv-sheet__force" data-force="focus">
            <Input label="Email" placeholder="you@example.com" />
          </div>
        </FieldDemo>
        <FieldDemo caption="Filled">
          <Input label="Email" defaultValue="mira@family.example" />
        </FieldDemo>
        <FieldDemo caption="Inline error">
          <Input label="Email" defaultValue="not-an-email" error="Enter a valid email address." />
        </FieldDemo>
        <FieldDemo caption="Disabled">
          <Input label="Email" defaultValue="mira@family.example" disabled />
        </FieldDemo>
      </FieldKindSection>

      <FieldKindSection name="<PasswordInput />">
        <FieldDemo caption="Rest">
          <PasswordInput label="Password" placeholder="Enter password" />
        </FieldDemo>
        <FieldDemo caption="Focused">
          <div className="pv-sheet__force" data-force="focus">
            <PasswordInput label="Password" placeholder="Enter password" />
          </div>
        </FieldDemo>
        <FieldDemo caption="Filled (revealed)">
          <PasswordInput label="Password" defaultValue="correct-horse-battery" />
        </FieldDemo>
        <FieldDemo caption="Inline error">
          <PasswordInput label="Password" defaultValue="short" error="Use at least 10 characters." />
        </FieldDemo>
        <FieldDemo caption="Disabled">
          <PasswordInput label="Password" defaultValue="correct-horse-battery" disabled />
        </FieldDemo>
      </FieldKindSection>

      <FieldKindSection name="<Select />">
        <FieldDemo caption="Rest">
          <Select label="Role" options={[{ value: 'member', label: 'Member' }, { value: 'admin', label: 'Admin' }]} />
        </FieldDemo>
        <FieldDemo caption="Focused">
          <div className="pv-sheet__force" data-force="focus">
            <Select label="Role" options={[{ value: 'member', label: 'Member' }, { value: 'admin', label: 'Admin' }]} />
          </div>
        </FieldDemo>
        <FieldDemo caption="Filled">
          <Select
            label="Role"
            defaultValue="admin"
            options={[{ value: 'member', label: 'Member' }, { value: 'admin', label: 'Admin' }]}
          />
        </FieldDemo>
        <FieldDemo caption="Inline error">
          <Select
            label="Role"
            error="Choose a role."
            options={[{ value: '', label: 'Choose one' }, { value: 'member', label: 'Member' }]}
          />
        </FieldDemo>
        <FieldDemo caption="Disabled">
          <Select
            label="Role"
            defaultValue="member"
            disabled
            options={[{ value: 'member', label: 'Member' }, { value: 'admin', label: 'Admin' }]}
          />
        </FieldDemo>
      </FieldKindSection>

      <FieldKindSection name="<Textarea />">
        <FieldDemo caption="Rest">
          <Textarea label="Note" placeholder="Add a note…" />
        </FieldDemo>
        <FieldDemo caption="Focused">
          <div className="pv-sheet__force" data-force="focus">
            <Textarea label="Note" placeholder="Add a note…" />
          </div>
        </FieldDemo>
        <FieldDemo caption="Filled">
          <Textarea label="Note" defaultValue="Renewed the Google permission for family.archive@gmail.com on 4 Jan." />
        </FieldDemo>
        <FieldDemo caption="Inline error">
          <Textarea label="Note" error="This can't be empty." />
        </FieldDemo>
        <FieldDemo caption="Disabled">
          <Textarea label="Note" defaultValue="Renewed the Google permission for family.archive@gmail.com on 4 Jan." disabled />
        </FieldDemo>
      </FieldKindSection>

      <FieldKindSection name="<Checkbox />">
        <FieldDemo caption="Rest">
          <Checkbox label="Remember me" />
        </FieldDemo>
        <FieldDemo caption="Focused">
          <div className="pv-sheet__force" data-force="focus">
            <Checkbox label="Remember me" />
          </div>
        </FieldDemo>
        <FieldDemo caption="Checked">
          <Checkbox label="Remember me" defaultChecked />
        </FieldDemo>
        <FieldDemo caption="Inline error">
          <Checkbox label="Accept the terms" error="You need to accept before continuing." />
        </FieldDemo>
        <FieldDemo caption="Disabled">
          <Checkbox label="Remember me" disabled />
        </FieldDemo>
      </FieldKindSection>

      <FieldKindSection name="<Radio />">
        <FieldDemo caption="Rest">
          <Radio label="Member" name="pv-sheet-radio-rest" />
        </FieldDemo>
        <FieldDemo caption="Focused">
          <div className="pv-sheet__force" data-force="focus">
            <Radio label="Member" name="pv-sheet-radio-focus" />
          </div>
        </FieldDemo>
        <FieldDemo caption="Checked">
          <Radio label="Member" name="pv-sheet-radio-checked" defaultChecked />
        </FieldDemo>
        <FieldDemo caption="Inline error">
          <Radio label="Member" name="pv-sheet-radio-error" error="Choose a role." />
        </FieldDemo>
        <FieldDemo caption="Disabled">
          <Radio label="Member" name="pv-sheet-radio-disabled" disabled />
        </FieldDemo>
      </FieldKindSection>

      <FieldKindSection name="<Switch />">
        <FieldDemo caption="Rest">
          <Switch label="Dark mode" />
        </FieldDemo>
        <FieldDemo caption="Focused">
          <div className="pv-sheet__force" data-force="focus">
            <Switch label="Dark mode" />
          </div>
        </FieldDemo>
        <FieldDemo caption="On">
          <Switch label="Dark mode" defaultChecked />
        </FieldDemo>
        <FieldDemo caption="Inline error">
          <Switch label="Enable backups" error="Backups need at least one active account." />
        </FieldDemo>
        <FieldDemo caption="Disabled">
          <Switch label="Dark mode" disabled />
        </FieldDemo>
      </FieldKindSection>
    </div>
  );
}

const ACCOUNT_PILLS: { tone: StatusTone; label: string }[] = [
  { tone: 'success', label: 'Active' },
  { tone: 'warning', label: 'Permission expired' },
  { tone: 'danger', label: 'Error' },
];

const JOB_PILLS: { tone: StatusTone; label: string }[] = [
  { tone: 'neutral', label: 'Waiting' },
  { tone: 'info', label: 'Running' },
  { tone: 'success', label: 'Finished' },
  { tone: 'danger', label: 'Failed' },
];

function DotIcon() {
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden="true">
      <circle cx="4" cy="4" r="3.2" fill="currentColor" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M1.8 5.2l2.1 2.1L8.2 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <circle cx="5" cy="5" r="3.8" stroke="currentColor" strokeWidth="1.1" />
      <path d="M5 3v2.2l1.6 1" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M5 1.3l4.2 7.4H0.8L5 1.3Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
      <path d="M5 4v1.9" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      <circle cx="5" cy="7.2" r="0.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

const PILL_ICON: Record<string, ReactNode> = {
  Active: <CheckIcon />,
  'Permission expired': <ClockIcon />,
  Error: <WarningIcon />,
  Waiting: <ClockIcon />,
  Running: <DotIcon />,
  Finished: <CheckIcon />,
  Failed: <WarningIcon />,
};

function PillsSection() {
  return (
    <div className="pv-sheet__stack">
      <div>
        <p className="pv-sheet__component-name">
          <code>&lt;StatusPill tone /&gt;</code> — account health
        </p>
        <div className="pv-sheet__pill-row">
          {ACCOUNT_PILLS.map((pill) => (
            <StatusPill key={pill.label} tone={pill.tone} icon={PILL_ICON[pill.label]}>
              {pill.label}
            </StatusPill>
          ))}
        </div>
      </div>
      <div>
        <p className="pv-sheet__component-name">
          <code>&lt;StatusPill tone /&gt;</code> — job status
        </p>
        <div className="pv-sheet__pill-row">
          {JOB_PILLS.map((pill) => (
            <StatusPill key={pill.label} tone={pill.tone} icon={PILL_ICON[pill.label]}>
              {pill.label}
            </StatusPill>
          ))}
        </div>
      </div>
    </div>
  );
}

function StorageBarSection() {
  return (
    <div className="pv-sheet__field-row">
      <FieldDemo caption="Normal">
        <div className="pv-sheet__bar-demo">
          <QuotaBar usedBytes={40 * 1024 ** 3} totalBytes={100 * 1024 ** 3} />
        </div>
      </FieldDemo>
      <FieldDemo caption="Nearing the limit">
        <div className="pv-sheet__bar-demo">
          <QuotaBar usedBytes={88 * 1024 ** 3} totalBytes={100 * 1024 ** 3} />
        </div>
      </FieldDemo>
      <FieldDemo caption="Past it">
        <div className="pv-sheet__bar-demo">
          <QuotaBar usedBytes={112 * 1024 ** 3} totalBytes={100 * 1024 ** 3} />
        </div>
      </FieldDemo>
    </div>
  );
}

const SHEET_NODES: FileNode[] = [
  {
    id: 'sheet-folder',
    parentId: null,
    spaceId: 'sheet-space',
    name: 'Shared documents',
    type: 'folder',
    sizeBytes: null,
    state: 'ready',
    modifiedAt: '2026-07-20T10:00:00Z',
    starredAt: '2026-07-21T09:00:00Z',
    versionCount: 0,
  },
  {
    id: 'sheet-file',
    parentId: null,
    spaceId: 'sheet-space',
    name: 'Household budget.xlsx',
    type: 'file',
    sizeBytes: 218 * 1024,
    state: 'ready',
    modifiedAt: '2026-07-15T14:22:00Z',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    starredAt: null,
    // Two earlier versions, so the sheet shows the `v3` badge and the version action beside a row that has
    // history — both are invisible on a file that has none (DESIGN.md §4.7).
    versionCount: 2,
  },
];

const NOOP_SORT_FIELD: SortField = 'name';
const NOOP_SORT_DIRECTION: SortDirection = 'asc';
const EMPTY_SELECTION = new Set<string>();

function FileRowSection() {
  return (
    <div className="pv-sheet__field-row pv-sheet__field-row--wide">
      <FieldDemo caption="Desktop row — rest">
        <FileTable
          rows={SHEET_NODES}
          sortField={NOOP_SORT_FIELD}
          sortDirection={NOOP_SORT_DIRECTION}
          onSort={() => {}}
          selectedIds={EMPTY_SELECTION}
          onToggleSelect={() => {}}
          onToggleSelectAll={() => {}}
          onOpenFolder={() => {}}
          onDownload={() => {}}
          onRename={() => {}}
          onMove={() => {}}
          onDelete={() => {}}
          onOpenMobileActions={() => {}}
          onPreview={() => {}}
          canPreview={() => true}
          onCopy={() => {}}
          onToggleStar={() => {}}
          onShowVersions={() => {}}
        />
      </FieldDemo>
      <FieldDemo caption="Desktop row — hovered">
        <div className="pv-sheet__force" data-force="hover">
          <FileTable
            rows={SHEET_NODES}
            sortField={NOOP_SORT_FIELD}
            sortDirection={NOOP_SORT_DIRECTION}
            onSort={() => {}}
            selectedIds={EMPTY_SELECTION}
            onToggleSelect={() => {}}
            onToggleSelectAll={() => {}}
            onOpenFolder={() => {}}
            onDownload={() => {}}
            onRename={() => {}}
            onMove={() => {}}
            onDelete={() => {}}
            onOpenMobileActions={() => {}}
            onPreview={() => {}}
            canPreview={() => true}
            onCopy={() => {}}
            onToggleStar={() => {}}
            onShowVersions={() => {}}
          />
        </div>
      </FieldDemo>
      <FieldDemo caption="Mobile card — rest">
        <div className="pv-sheet__mobile-frame">
          <FileTable
            rows={SHEET_NODES}
            sortField={NOOP_SORT_FIELD}
            sortDirection={NOOP_SORT_DIRECTION}
            onSort={() => {}}
            selectedIds={EMPTY_SELECTION}
            onToggleSelect={() => {}}
            onToggleSelectAll={() => {}}
            onOpenFolder={() => {}}
            onDownload={() => {}}
            onRename={() => {}}
            onMove={() => {}}
            onDelete={() => {}}
            onOpenMobileActions={() => {}}
            onPreview={() => {}}
            canPreview={() => true}
            onCopy={() => {}}
            onToggleStar={() => {}}
            onShowVersions={() => {}}
          />
        </div>
      </FieldDemo>
      <FieldDemo caption="Mobile card — hovered">
        <div className="pv-sheet__mobile-frame pv-sheet__force" data-force="hover">
          <FileTable
            rows={SHEET_NODES}
            sortField={NOOP_SORT_FIELD}
            sortDirection={NOOP_SORT_DIRECTION}
            onSort={() => {}}
            selectedIds={EMPTY_SELECTION}
            onToggleSelect={() => {}}
            onToggleSelectAll={() => {}}
            onOpenFolder={() => {}}
            onDownload={() => {}}
            onRename={() => {}}
            onMove={() => {}}
            onDelete={() => {}}
            onOpenMobileActions={() => {}}
            onPreview={() => {}}
            canPreview={() => true}
            onCopy={() => {}}
            onToggleStar={() => {}}
            onShowVersions={() => {}}
          />
        </div>
      </FieldDemo>
    </div>
  );
}

const SHORT_PATH = [
  { id: null, label: 'My files' },
  { id: 'a', label: 'Wedding photos' },
];
const LONG_PATH = [
  { id: null, label: 'My files' },
  { id: 'a', label: 'Tax returns 2025' },
  { id: 'b', label: 'Prior years' },
  { id: 'c', label: '2019' },
  { id: 'd', label: 'Receipts' },
];

function FolderPathSection() {
  return (
    <div className="pv-sheet__stack">
      <FieldDemo caption="Short — every level shown">
        <Breadcrumb items={SHORT_PATH} onNavigate={() => {}} />
      </FieldDemo>
      <FieldDemo caption="Long — collapsed behind an ellipsis">
        <Breadcrumb items={LONG_PATH} onNavigate={() => {}} />
      </FieldDemo>
    </div>
  );
}

function ToastsSection() {
  return (
    <div className="pv-sheet__toast-row">
      <div className="pv-toast pv-toast--success pv-sheet__static-toast">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
          <path d="M5 8.2l2 2 4-4.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="pv-toast__message">Saved allowance</span>
      </div>
      <div className="pv-toast pv-toast--danger pv-sheet__static-toast">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
          <path d="M8 5.2v3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="8" cy="10.7" r="0.8" fill="currentColor" />
        </svg>
        <span className="pv-toast__message">Couldn't reach the server</span>
      </div>
      <div className="pv-toast pv-toast--neutral pv-sheet__static-toast">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
          <path d="M8 7.2v3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="8" cy="5.1" r="0.8" fill="currentColor" />
        </svg>
        <span className="pv-toast__message">Upload queued</span>
      </div>
    </div>
  );
}

function DialogShellSection() {
  return (
    <div className="pv-sheet__dialog-frame">
      <div className="pv-dialog pv-sheet__static-dialog">
        <h2 className="pv-dialog__title">Remove Kip Alden?</h2>
        <p className="pv-dialog__description">This removes their login. This can't be undone.</p>
        <div className="pv-dialog__footer">
          <Button variant="secondary" size="sm">
            Cancel
          </Button>
          <Button variant="destructive" size="sm">
            Remove member
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The pieces added with the member-facing work of 2026-07-28 (DESIGN.md §4.7, §4.8, §6.7 — anything new
 * belongs on this sheet in the same pass).
 *
 * The tray is the real component with real rows, because it takes no network: what is worth seeing is that a
 * name clash offers *two* answers rather than one, and that the batch controls appear only when they would do
 * something. The version row is static markup on the real class names — `VersionsDialog` fetches when it
 * opens, and a sheet that made requests would be a worse sheet.
 */
function MemberFeaturesSection() {
  const trayItems: UploadItem[] = [
    { id: 'sheet-clash', name: 'Household budget.xlsx', sizeBytes: 218 * 1024, status: 'name-taken', progress: 0, existingIsFile: true },
    { id: 'sheet-folder-clash', name: 'Receipts', sizeBytes: 0, status: 'name-taken', progress: 0, existingIsFile: false },
    { id: 'sheet-failed', name: 'holiday-video.mp4', sizeBytes: 900 * 1024 * 1024, status: 'failed', progress: 40, errorMessage: 'The connection stopped before all of the file arrived.' },
    { id: 'sheet-moving', name: 'scan.pdf', sizeBytes: 2 * 1024 * 1024, status: 'uploading', progress: 62 },
  ];
  const noop = () => {};

  return (
    <div className="pv-sheet__stack">
      <FieldDemo caption="<UploadTray /> — a name clash offers both answers; the batch row appears only when it would act">
        <div className="pv-sheet__tray-frame">
          <UploadTray
            items={trayItems}
            collapsed={false}
            onToggleCollapse={noop}
            onDismiss={noop}
            onPause={noop}
            onResume={noop}
            onCancel={noop}
            onRetry={noop}
            onReplace={noop}
            onKeepBoth={noop}
            onPauseAll={noop}
            onResumeAll={noop}
            onCancelAll={noop}
            onRetryAllFailed={noop}
          />
        </div>
      </FieldDemo>

      <FieldDemo caption="Version row (VersionsDialog) — Download without restoring, and Restore that is its own undo">
        <ul className="pv-versions__list">
          <li className="pv-versions__row">
            <div className="pv-versions__text">
              <p className="pv-versions__label">The version before this one</p>
              <p className="pv-versions__meta">204 KB · uploaded 12 Jul 2026 · replaced 28 Jul 2026</p>
            </div>
            <div className="pv-versions__actions">
              <Button variant="ghost" size="sm">
                Download
              </Button>
              <Button variant="secondary" size="sm">
                Restore
              </Button>
            </div>
          </li>
          <li className="pv-versions__row">
            <div className="pv-versions__text">
              <p className="pv-versions__label">2 versions ago</p>
              <p className="pv-versions__meta">198 KB · uploaded 3 Jul 2026 · replaced 12 Jul 2026</p>
            </div>
            <div className="pv-versions__actions">
              <Button variant="ghost" size="sm">
                Download
              </Button>
              <Button variant="secondary" size="sm">
                Restore
              </Button>
            </div>
          </li>
        </ul>
      </FieldDemo>

      <FieldDemo caption="Search result row — the path is what makes a global result readable">
        <ul className="pv-search__results">
          <li className="pv-search__row">
            <FileTypeIcon node={SHEET_NODES[1]} />
            <div className="pv-search__text">
              <p className="pv-search__name">
                IMG_0431.jpg
                <span className="pv-search__star" aria-label="Starred">
                  ★
                </span>
              </p>
              <p className="pv-search__meta">
                <span className="pv-search__path">Photos/Corfu 2024</span> · 3.4 MB · 15 Jul 2026
              </p>
            </div>
            <div className="pv-search__actions">
              <Button variant="ghost" size="sm">
                Preview
              </Button>
              <Button variant="secondary" size="sm">
                Download
              </Button>
              <Button variant="ghost" size="sm">
                Show
              </Button>
            </div>
          </li>
        </ul>
      </FieldDemo>

      <FieldDemo caption="Preview fallback — a kind the app won't render inline is an offer, not an apology">
        <div className="pv-preview__fallback">
          <p className="pv-preview__fallback-text">
            This file is larger than 25.0 MB, so it opens by downloading instead.
          </p>
          <Button>Download instead</Button>
        </div>
      </FieldDemo>
    </div>
  );
}

function SkeletonsSection() {
  return (
    <div className="pv-sheet__stack">
      <FieldDemo caption="<FileTableSkeleton /> — file row and card">
        <FileTableSkeleton rowCount={2} />
      </FieldDemo>
      <FieldDemo caption="<SkeletonBlock /> — summary block">
        <div className="pv-sheet__summary-skeleton">
          <SkeletonBlock width="90px" height="11px" />
          <SkeletonBlock width="60px" height="22px" />
          <SkeletonBlock width="140px" height="11px" />
        </div>
      </FieldDemo>
    </div>
  );
}

function NoAccountsIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path
        d="M8 24a8 8 0 0 1 3.6-15.1 9 9 0 0 1 17 2.4A6.5 6.5 0 0 1 32 24H8Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M14 30h12M16 34h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function EmptyStateSection() {
  return (
    <div className="pv-sheet__empty-frame">
      <EmptyState
        icon={<NoAccountsIcon />}
        title="No Drives have been added yet"
        description="Pool capacity comes from linked Google accounts. Add one to get started."
        action={{ label: 'Add account to pool', onClick: () => {} }}
      />
    </div>
  );
}

interface ContrastRow {
  fg: string;
  swatch: string;
  ratios: { bg: number; surface: number; raised: number; sunken: number };
}

const LIGHT_CONTRAST: ContrastRow[] = [
  { fg: 'text', swatch: '#0F1A15', ratios: { bg: 16.99, surface: 17.81, raised: 16.09, sunken: 15.52 } },
  { fg: 'secondary text', swatch: '#4A5A52', ratios: { bg: 6.97, surface: 7.3, raised: 6.59, sunken: 6.36 } },
  { fg: 'muted text', swatch: '#78877F', ratios: { bg: 3.6, surface: 3.77, raised: 3.4, sunken: 3.28 } },
  { fg: 'accent', swatch: '#0E7350', ratios: { bg: 5.59, surface: 5.85, raised: 5.29, sunken: 5.1 } },
  { fg: 'success', swatch: '#0E7350', ratios: { bg: 5.59, surface: 5.85, raised: 5.29, sunken: 5.1 } },
  { fg: 'warning', swatch: '#9A6410', ratios: { bg: 4.76, surface: 4.99, raised: 4.51, sunken: 4.35 } },
  { fg: 'danger', swatch: '#B42318', ratios: { bg: 6.27, surface: 6.57, raised: 5.94, sunken: 5.73 } },
  { fg: 'info', swatch: '#1B5FA8', ratios: { bg: 6.17, surface: 6.46, raised: 5.84, sunken: 5.63 } },
];

const DARK_CONTRAST: ContrastRow[] = [
  { fg: 'text', swatch: '#E9EFEA', ratios: { bg: 16.54, surface: 15.42, raised: 14.07, sunken: 15.97 } },
  { fg: 'secondary text', swatch: '#A8B5AD', ratios: { bg: 9.08, surface: 8.46, raised: 7.72, sunken: 8.77 } },
  { fg: 'muted text', swatch: '#7C8A82', ratios: { bg: 5.34, surface: 4.98, raised: 4.55, sunken: 5.16 } },
  { fg: 'accent', swatch: '#4FC48D', ratios: { bg: 8.83, surface: 8.24, raised: 7.51, sunken: 8.53 } },
  { fg: 'success', swatch: '#4FC48D', ratios: { bg: 8.83, surface: 8.24, raised: 7.51, sunken: 8.53 } },
  { fg: 'warning', swatch: '#E0A94A', ratios: { bg: 9.14, surface: 8.52, raised: 7.77, sunken: 8.82 } },
  { fg: 'danger', swatch: '#F97066', ratios: { bg: 6.93, surface: 6.46, raised: 5.89, sunken: 6.69 } },
  { fg: 'info', swatch: '#6BA6E8', ratios: { bg: 7.58, surface: 7.06, raised: 6.45, sunken: 7.32 } },
];

function verdict(ratio: number): { label: string; tone: StatusTone } {
  if (ratio >= 4.5) return { label: 'AA', tone: 'success' };
  if (ratio >= 3) return { label: 'Large text only', tone: 'warning' };
  return { label: 'Fails', tone: 'danger' };
}

function ContrastTable({ mode, rows }: { mode: string; rows: ContrastRow[] }) {
  return (
    <div className="pv-sheet__table-wrap">
      <p className="pv-sheet__subheading">{mode}</p>
      <table className="pv-sheet__table pv-sheet__table--contrast">
        <thead>
          <tr>
            <th scope="col">Foreground</th>
            <th scope="col">on bg</th>
            <th scope="col">on surface</th>
            <th scope="col">on raised</th>
            <th scope="col">on sunken</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.fg}>
              <th scope="row">
                <span className="pv-sheet__swatch" style={{ background: row.swatch }} aria-hidden="true" />
                {row.fg}
              </th>
              {(['bg', 'surface', 'raised', 'sunken'] as const).map((surface) => {
                const ratio = row.ratios[surface];
                const v = verdict(ratio);
                return (
                  <td key={surface}>
                    <span className="pv-sheet__ratio">{ratio.toFixed(2)}:1</span>
                    <StatusPill tone={v.tone}>{v.label}</StatusPill>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ContrastAuditSection() {
  return (
    <div className="pv-sheet__stack">
      <p className="pv-sheet__audit-note">
        WCAG 2.1 contrast ratios, computed from the exact token hex values (relative-luminance formula). AA requires
        4.5:1 for normal text and 3:1 for large text or graphical/UI components; flagged below rather than adjusted.
      </p>
      <ContrastTable mode="Light" rows={LIGHT_CONTRAST} />
      <ContrastTable mode="Dark" rows={DARK_CONTRAST} />
      <div className="pv-sheet__audit-flags">
        <p className="pv-sheet__audit-flags-title">Flagged</p>
        <ul>
          <li>
            Light mode <code>muted text</code> reaches only 3.28–3.77:1 against every surface — below the 4.5:1
            normal-text threshold on all four. Fine for large text or as a paired icon/label, not for small body
            copy carrying meaning on its own.
          </li>
          <li>
            Light mode <code>warning</code> on <code>sunken</code> is 4.35:1 — just under the 4.5:1 threshold. It
            passes on bg/surface/raised; avoid rendering warning text on a sunken background at body size.
          </li>
        </ul>
      </div>
    </div>
  );
}

/* ---- added with the 2026-07-28 design pass (DESIGN.md §6.4) ---- */

function PageHeaderSection() {
  return (
    <div className="pv-sheet__stack">
      <div>
        <p className="pv-sheet__component-name">
          <code>&lt;PageHeader title description actions /&gt;</code>
        </p>
        <PageHeader
          title="Overview"
          description="3 items need your attention."
          actions={
            <SegmentedControl
              label="Pool view (reference)"
              segments={[
                { value: 'healthy', label: 'Healthy' },
                { value: 'problems', label: '3 problems' },
                { value: 'allocation', label: 'Over-allocated' },
              ]}
              value="problems"
              onChange={() => {}}
            />
          }
        />
      </div>
      <div>
        <p className="pv-sheet__component-name">Without actions</p>
        <PageHeader title="Members" description="People who log into the household vault." />
      </div>
    </div>
  );
}

function CardSection() {
  return (
    <div className="pv-sheet__card-row">
      <Card label="Members" footer={<CardFooterLink to="/members">Manage members</CardFooterLink>}>
        <p className="pv-sheet__demo-caption">
          An eyebrow, a body, and a footer hand-off. The eyebrow is <code>&lt;SectionLabel /&gt;</code>, which also
          stands alone above a group of cards.
        </p>
      </Card>
      <Card>
        <p className="pv-sheet__demo-caption">No eyebrow and no footer — the plain panel.</p>
      </Card>
      <Card label="With an aside" aside={<StatusPill tone="success">Healthy</StatusPill>}>
        <p className="pv-sheet__demo-caption">The aside sits opposite the eyebrow on the same line.</p>
      </Card>
    </div>
  );
}

function SegmentedControlSection() {
  const segments = [
    { value: 'healthy' as const, label: 'Healthy' },
    { value: 'problems' as const, label: '3 problems' },
    { value: 'allocation' as const, label: 'Over-allocated' },
  ];
  return (
    <div className="pv-sheet__stack">
      <p className="pv-sheet__component-name">
        <code>&lt;SegmentedControl label segments value onChange /&gt;</code> — a <code>radiogroup</code>; arrow keys
        move between segments and only the selected one is a tab stop.
      </p>
      <div className="pv-sheet__field-row">
        <FieldDemo caption="First selected">
          <SegmentedControl label="Reference A" segments={segments} value="healthy" onChange={() => {}} />
        </FieldDemo>
        <FieldDemo caption="Middle selected">
          <SegmentedControl label="Reference B" segments={segments} value="problems" onChange={() => {}} />
        </FieldDemo>
        <FieldDemo caption="One segment unavailable">
          <SegmentedControl
            label="Reference C"
            segments={[segments[0], { ...segments[1], label: '0 problems', disabled: true }, segments[2]]}
            value="healthy"
            onChange={() => {}}
          />
        </FieldDemo>
      </div>
    </div>
  );
}

function GearIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="2.4" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M9 1.8v1.6M9 14.6v1.6M16.2 9h-1.6M3.4 9H1.8m11.1-5.1-1.1 1.1m-6.6 6.6-1.1 1.1m0-8.8 1.1 1.1m6.6 6.6 1.1 1.1"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconButtonSection() {
  return (
    <div className="pv-sheet__field-row">
      <FieldDemo caption='variant="outlined", size="md"'>
        <IconButton label="Settings" icon={<GearIcon />} />
      </FieldDemo>
      <FieldDemo caption='variant="bare", size="sm"'>
        <IconButton label="Settings" variant="bare" size="sm" icon={<GearIcon />} />
      </FieldDemo>
      <FieldDemo caption="Pressed (aria-pressed)">
        <IconButton label="Settings" icon={<GearIcon />} aria-pressed="true" />
      </FieldDemo>
      <FieldDemo caption="Disabled">
        <IconButton label="Settings" icon={<GearIcon />} disabled />
      </FieldDemo>
    </div>
  );
}

function MeterSection() {
  return (
    <div className="pv-sheet__stack">
      <p className="pv-sheet__component-name">
        <code>&lt;Meter value tone size readout /&gt;</code> — one bar, one proportion. The quota bar and the
        account cards are both built on it.
      </p>
      <div className="pv-sheet__meter-grid">
        <Meter value={0.3} tone="accent" size="md" label="Reference, healthy" readout="30%" />
        <Meter value={0.94} tone="warning" size="md" label="Reference, nearly full" readout="94%" />
        <Meter value={1} tone="danger" size="md" label="Reference, over" readout="100%" />
        <Meter value={0} tone="neutral" size="md" label="Reference, unreadable" readout="—" readoutTone="danger" />
        <Meter value={0.45} tone="accent" size="sm" label="Reference, small" readout="45%" />
        <Meter value={0.45} tone="accent" size="sm" label="Reference, no readout" />
      </div>
    </div>
  );
}

function AttentionBannerSection() {
  return (
    <div className="pv-sheet__stack">
      <p className="pv-sheet__component-name">
        <code>&lt;AttentionBanner tone action /&gt;</code> — the tone sets the rail, the tint, the icon and the
        action's colour. The icon repeats what the colour says, so tone is never the only signal.
      </p>
      <div className="pv-sheet__attention-stack">
        <AttentionBanner tone="danger" action={{ label: 'Reconnect account', onClick: () => {} }}>
          carol@example.com lost its Drive access. Files stored on this account are inaccessible until it is
          reconnected.
        </AttentionBanner>
        <AttentionBanner tone="warning" action={{ label: 'Manage storage', onClick: () => {} }}>
          bob@example.com is 94% full — 28.2 GB used of 30 GB. Uploads stop routing to this account once it reaches
          capacity.
        </AttentionBanner>
        <AttentionBanner tone="info">
          57 GB is promised to members, comfortably within the pool's 110 GB capacity.
        </AttentionBanner>
      </div>
    </div>
  );
}

function BrandSection() {
  return (
    <div className="pv-sheet__field-row">
      <FieldDemo caption="Mark and wordmark">
        <Logo />
      </FieldDemo>
      <FieldDemo caption="Mark only (the name stays in the accessibility tree)">
        <Logo markOnly />
      </FieldDemo>
    </div>
  );
}

/**
 * The grid layout of a folder (DESIGN.md §4.10, §6.4) — the second of the two the member chooses between.
 *
 * Type icons in both, never thumbnails: Screens.md Screen 5's rule is unchanged, and the reason is that a
 * thumbnail grid means decrypting every file in a folder to draw one screen.
 */
function FileGridSection() {
  return (
    <div className="pv-sheet__field-row pv-sheet__field-row--wide">
      <FieldDemo caption="Grid — rest">
        <FileGrid
          rows={SHEET_NODES}
          selectedIds={EMPTY_SELECTION}
          onToggleSelect={() => {}}
          onOpenFolder={() => {}}
          onDownload={() => {}}
          onPreview={() => {}}
          canPreview={() => true}
          onOpenActions={() => {}}
        />
      </FieldDemo>
      <FieldDemo caption="Grid — hovered, overflow revealed">
        <div className="pv-sheet__force" data-force="hover">
          <FileGrid
            rows={SHEET_NODES}
            selectedIds={EMPTY_SELECTION}
            onToggleSelect={() => {}}
            onOpenFolder={() => {}}
            onDownload={() => {}}
            onPreview={() => {}}
            canPreview={() => true}
            onOpenActions={() => {}}
          />
        </div>
      </FieldDemo>
      <FieldDemo caption="Grid — selected">
        <FileGrid
          rows={SHEET_NODES}
          selectedIds={new Set(['sheet-file'])}
          onToggleSelect={() => {}}
          onOpenFolder={() => {}}
          onDownload={() => {}}
          onPreview={() => {}}
          canPreview={() => true}
          onOpenActions={() => {}}
        />
      </FieldDemo>
      <FieldDemo caption="<FileGridSkeleton /> — matching the tile geometry">
        <FileGridSkeleton count={4} />
      </FieldDemo>
    </div>
  );
}

/**
 * The preference field (DESIGN.md §4.10, §6.4).
 *
 * Deliberately **not** a component in `components/` — like the admin's setting field, it is used on exactly one
 * page, and a shared vocabulary that admits single-use pieces stops being a vocabulary. It is here because the
 * three states are worth being able to see side by side, and because a second preferences-shaped screen would
 * be the moment to extract it.
 *
 * Rendered from the real markup rather than by importing the page, which would drag its data loading in.
 */
function PreferenceFieldSection() {
  const states: { caption: string; isDefault: boolean; value: string }[] = [
    { caption: 'At its default — a quiet pill, not a warning', isDefault: true, value: 'light' },
    { caption: 'Changed — an inline undo, never a fourth button', isDefault: false, value: 'dark' },
  ];
  return (
    <div className="pv-sheet__field-row pv-sheet__field-row--wide">
      {states.map((state) => (
        <FieldDemo key={state.caption} caption={state.caption}>
          <div className="pv-prefs__field">
            <div className="pv-prefs__field-text">
              <div className="pv-prefs__field-label">
                <span>Theme</span>
                {state.isDefault && <StatusPill tone="neutral">Default</StatusPill>}
              </div>
              <p className="pv-prefs__field-help">
                Light is what PineVault is designed around. Matching your device follows its light and dark
                setting as it changes.
              </p>
              {!state.isDefault && (
                <button type="button" className="pv-prefs__undo">
                  Back to default
                </button>
              )}
            </div>
            <div className="pv-prefs__field-control">
              <SegmentedControl
                label="Theme"
                value={state.value}
                segments={[
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                  { value: 'system', label: 'Match my device' },
                ]}
                onChange={() => {}}
              />
            </div>
          </div>
        </FieldDemo>
      ))}
    </div>
  );
}

const SECTIONS: { id: string; title: string; render: () => ReactNode }[] = [
  { id: 'brand', title: 'Brand', render: BrandSection },
  { id: 'page-header', title: 'Page header', render: PageHeaderSection },
  { id: 'cards', title: 'Cards and section labels', render: CardSection },
  { id: 'buttons', title: 'Buttons', render: ButtonMatrix },
  { id: 'icon-buttons', title: 'Icon buttons', render: IconButtonSection },
  { id: 'segmented', title: 'Segmented control', render: SegmentedControlSection },
  { id: 'fields', title: 'Fields', render: FieldsSection },
  { id: 'pills', title: 'Status pills', render: PillsSection },
  { id: 'attention', title: 'Attention banners', render: AttentionBannerSection },
  { id: 'meters', title: 'Meters', render: MeterSection },
  { id: 'storage', title: 'Storage bar', render: StorageBarSection },
  { id: 'file-row', title: 'File row', render: FileRowSection },
  { id: 'file-grid', title: 'File grid', render: FileGridSection },
  { id: 'preference-field', title: 'Preference field', render: PreferenceFieldSection },
  { id: 'folder-path', title: 'Folder path', render: FolderPathSection },
  { id: 'toasts', title: 'Toasts', render: ToastsSection },
  { id: 'dialog', title: 'Dialog shell', render: DialogShellSection },
  { id: 'member-features', title: 'Versions, conflicts and search', render: MemberFeaturesSection },
  { id: 'skeletons', title: 'Skeletons', render: SkeletonsSection },
  { id: 'empty-state', title: 'Empty state pattern', render: EmptyStateSection },
  { id: 'contrast', title: 'Contrast audit', render: ContrastAuditSection },
];

/**
 * Screens.md Screen 16 — every reusable piece of PineVault, in every
 * condition, in both modes, laid out for reference rather than for display.
 * Not linked from Sidebar nav (Design.md §6.3 lists Overview/Members/Accounts/
 * Files only) — this is a build-time reference, reached directly by URL.
 */
export default function ComponentSheet() {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="pv-sheet">
      <header className="pv-sheet__header">
        <div>
          <h1 className="pv-sheet__title">Component sheet</h1>
          <p className="pv-sheet__description">
            Every reusable piece of PineVault, in every condition, in both modes — for reference, not for display.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={toggleTheme}>
          Switch to {theme === 'dark' ? 'light' : 'dark'} mode
        </Button>
      </header>

      {SECTIONS.map((section) => (
        <section key={section.id} className="pv-sheet__section" id={section.id}>
          <h2 className="pv-sheet__section-title">{section.title}</h2>
          {section.render()}
        </section>
      ))}
    </div>
  );
}
