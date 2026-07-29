import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { FileBrowserToolbar } from '@/components/FileBrowserToolbar';
import { FileTable, FileTableSkeleton } from '@/components/FileTable';
import { FileGrid, FileGridSkeleton } from '@/components/FileGrid';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { UploadDropzone } from '@/components/UploadDropzone';
import { UploadTray } from '@/components/UploadTray';
import { BottomSheet } from '@/components/BottomSheet';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { RenameDialog } from '@/components/RenameDialog';
import { NewFolderDialog } from '@/components/NewFolderDialog';
import { MoveDialog } from '@/components/MoveDialog';
import { PreviewOverlay } from '@/components/PreviewOverlay';
import { SpaceDialog } from '@/components/SpaceDialog';
import { VersionsDialog } from '@/components/VersionsDialog';
import { ToastStack } from '@/components/Toast';
import { ActivityPanel } from '@/components/ActivityPanel';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { usePreferences } from '@/lib/preferences';
import { useOnlineStatus } from '@/lib/useOnlineStatus';
import { indexedDbUploadStore, offlineQueueAvailable } from '@/lib/indexedDbUploadStore';
import {
  drain as drainOffline,
  enqueue as enqueueOffline,
  forget as forgetOffline,
  heldFor,
  mark as markHeld,
  queuedFor,
  releaseBytes,
} from '@/lib/offlineUploadQueue';
import { errorMessage } from '@/lib/errorMessage';
import { readDroppedContents } from '@/lib/dropEntries';
import { defaultDirectionFor, sortNodes } from '@/lib/sortNodes';
import { formatBytes } from '@/lib/format';
import * as nodesApi from '@/api/nodes';
import * as spacesApi from '@/api/spaces';
import * as uploadApi from '@/api/upload';
import * as downloadApi from '@/api/download';
import * as jobsApi from '@/api/jobs';
import type { UploadHandle } from '@/api/upload';
import type { Job, JobStatus } from '@/api/jobs';
import type { BreadcrumbItem, FileNode, SortDirection, SortField } from '@/types/files';
import type { Space } from '@/types/spaces';
import type { UploadItem, UploadStatus } from '@/types/upload';
import type { ViewPreference } from '@/types/preferences';
import type { ActivityEntry } from '@/types/activity';
import './Files.css';

type LoadState = 'loading' | 'loaded' | 'error';
type ActionTarget = { kind: 'single'; node: FileNode } | { kind: 'bulk'; ids: string[] } | null;

/**
 * The second phase of an upload (Screens.md Screen 6): the bytes are in and the server is chunking,
 * encrypting and replicating them. No percentage is meaningful here, so the tray shows the
 * indeterminate "working" state and follows the job instead.
 */
function jobStatusToUploadStatus(status: JobStatus): UploadStatus {
  switch (status) {
    case 'queued':
      return 'waiting';
    case 'active':
      return 'working';
    case 'completed':
      return 'finished';
    case 'failed':
      return 'failed';
  }
}

/** BFS over a node's descendants via repeated `listNodes` calls — used only for the delete-confirm copy. */
async function countDescendants(spaceId: string, nodeId: string): Promise<number> {
  let count = 0;
  let frontier = [nodeId];
  while (frontier.length > 0) {
    const lists = await Promise.all(frontier.map((id) => nodesApi.listNodes(spaceId, id)));
    const childNodes = lists.flat();
    count += childNodes.length;
    frontier = childNodes.filter((n) => n.type === 'folder').map((n) => n.id);
  }
  return count;
}

function FolderEmptyIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path
        d="M6 12.4c0-1.3 1.1-2.4 2.4-2.4h6.6l2.6 3h13.6c1.3 0 2.4 1.1 2.4 2.4v12.2c0 1.3-1.1 2.4-2.4 2.4H8.4C7.1 30 6 28.9 6 27.6V12.4Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SearchEmptyIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="17" cy="17" r="10" stroke="currentColor" strokeWidth="1.4" />
      <path d="M24.5 24.5L32 32" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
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

export default function Files() {
  const { user } = useAuthOutletContext();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  /**
   * The member's own preferences (DESIGN.md §4.10). Six of them land on this page: which layout a folder opens
   * as, how it is sorted, which space it starts in, whether a delete stops to ask, and the two upload
   * notifications.
   */
  const preferences = usePreferences();

  const [spaces, setSpaces] = useState<Space[]>([]);
  /**
   * Which space is showing, **derived** rather than stored — and the reason is a race worth stating.
   *
   * Three things can name a space and they arrive at different times: an explicit click (immediately), a
   * `spaceId` in the URL from a search hit's "Show" (on the first render), and the member's own "open in"
   * preference (a request or two later, `lib/preferences.ts`). Held in state and set from an effect, the
   * preference would always lose the race on a first visit — the list would settle on the first space before
   * anything had said which one was wanted, and nothing would move it afterwards. Derived, whichever source is
   * present wins in this order and a late-arriving preference simply takes effect.
   *
   * It also only ever returns a space that is really in the list, which folds in two cases the old code
   * handled separately: a hand-edited or stale link naming a space that isn't theirs, and the space the member
   * was looking at being deleted underneath them. Both fall through to their first space rather than to an
   * empty listing for something that isn't there.
   */
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const urlSpaceId = searchParams.get('spaceId');
  const activeSpaceId = useMemo(() => {
    for (const candidate of [selectedSpaceId, urlSpaceId, preferences.defaultSpace]) {
      if (candidate && spaces.some((s) => s.id === candidate)) return candidate;
    }
    return spaces[0]?.id ?? null;
  }, [selectedSpaceId, urlSpaceId, preferences.defaultSpace, spaces]);
  /**
   * Seeded from the URL so a search hit's "Show" lands on the right folder (`pages/Search.tsx`).
   *
   * Read once, as the initial value, rather than followed: after the first render this page owns where it
   * is, and re-reading the query would drag the member back to the folder they arrived at every time they
   * navigated away from it.
   */
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(() => searchParams.get('folderId'));
  const [children, setChildren] = useState<FileNode[]>([]);
  const [breadcrumbItems, setBreadcrumbItems] = useState<BreadcrumbItem[]>([]);
  /**
   * Sort and layout, derived from the preference until the member says otherwise — the same pattern as
   * `activeSpaceId` above, and for the same reason: the preference arrives a request after the first render,
   * so a `useState` seeded from it would be seeded from the *default* and never corrected.
   *
   * The override is what makes "default" mean default rather than mandatory. Clicking a column or the layout
   * toggle sets it for this visit; the preference decides what the next visit opens as. Which is why the
   * toolbar's toggle deliberately does not write the preference back — glancing at the grid once should not
   * change how every folder opens from then on.
   */
  const [sortOverride, setSortOverride] = useState<{ field: SortField; direction: SortDirection } | null>(null);
  const [viewOverride, setViewOverride] = useState<ViewPreference | null>(null);
  const sortField = sortOverride?.field ?? preferences.defaultSortField;
  const sortDirection = sortOverride?.direction ?? preferences.defaultSortDirection;
  const view = viewOverride ?? preferences.defaultView;
  const [filterValue, setFilterValue] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [reloadToken, setReloadToken] = useState(0);

  const [mobileActionNode, setMobileActionNode] = useState<FileNode | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ActionTarget>(null);
  const [deleteDescendantCount, setDeleteDescendantCount] = useState<number | null>(null);
  const [renameTarget, setRenameTarget] = useState<FileNode | null>(null);
  const [moveTarget, setMoveTarget] = useState<ActionTarget>(null);
  const [moveFolders, setMoveFolders] = useState<FileNode[]>([]);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [dialogSubmitting, setDialogSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false);
  const [spaceBeingEdited, setSpaceBeingEdited] = useState<Space | null>(null);
  const [spaceDeleteTarget, setSpaceDeleteTarget] = useState<Space | null>(null);

  const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
  const [versionsTarget, setVersionsTarget] = useState<FileNode | null>(null);

  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [trayCollapsed, setTrayCollapsed] = useState(false);
  const [isDraggingOverWindow, setIsDraggingOverWindow] = useState(false);
  const [activityPanelOpen, setActivityPanelOpen] = useState(false);
  const [seenFailureIds, setSeenFailureIds] = useState<Set<string>>(new Set());

  const { toasts, showToast, dismissToast } = useToasts();

  const filesByUploadIdRef = useRef<Map<string, File>>(new Map());
  const handlesByUploadIdRef = useRef<Map<string, UploadHandle>>(new Map());
  const jobIdByUploadIdRef = useRef<Map<string, string>>(new Map());
  const hiddenInputRef = useRef<HTMLInputElement>(null);
  /**
   * A second hidden input carrying `webkitdirectory`, because that attribute cannot be toggled usefully on
   * one: a browser decides which picker to show when the input is clicked, and flipping the attribute
   * beforehand is unreliable across browsers. Two inputs, one intent each.
   */
  const hiddenFolderInputRef = useRef<HTMLInputElement>(null);
  /** The space a given upload was started in, so a mid-upload space switch doesn't misfile it. */
  const spaceByUploadIdRef = useRef<Map<string, string>>(new Map());
  /** And the folder, for the same reason — a queued upload may be sent long after the view moved on. */
  const parentByUploadIdRef = useRef<Map<string, string | null>>(new Map());

  const online = useOnlineStatus();

  const quotaBytes = user.quotaBytes;
  const activeSpace = useMemo(() => spaces.find((s) => s.id === activeSpaceId) ?? null, [spaces, activeSpaceId]);

  // The whole account's usage is the sum across spaces, which is what the sidebar's allowance bar
  // shows — one number derived from the same source as the per-space figures, so they can't drift.
  // Until they arrive the figure from /api/me stands in, so the bar never flashes an empty 0 B
  // (DESIGN.md §6.5).
  const usedBytes = useMemo(
    () => (spaces.length === 0 ? user.usedBytes : spaces.reduce((total, s) => total + s.usedBytes, 0)),
    [spaces, user.usedBytes],
  );

  const refreshSpaces = useCallback(async (): Promise<Space[]> => {
    const list = await spacesApi.listSpaces();
    setSpaces(list);
    return list;
  }, []);

  // The member always has at least one space (the backend guarantees it), so the first load can
  // settle on one without an intermediate "pick a space" state. Which one is worked out by `activeSpaceId`
  // above rather than here — this effect only has to fetch the list.
  useEffect(() => {
    let cancelled = false;
    async function loadSpaces() {
      try {
        await refreshSpaces();
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void loadSpaces();
    return () => {
      cancelled = true;
    };
  }, [refreshSpaces]);

  // Loads the current folder's children + breadcrumb from the real API (/api/nodes) whenever the
  // space or folder changes, or a mutation asks for a refresh via reloadToken.
  useEffect(() => {
    if (!activeSpaceId) return;
    let cancelled = false;
    const spaceId = activeSpaceId;
    async function load() {
      setLoadState('loading');
      try {
        const [childNodes, crumb] = await Promise.all([
          nodesApi.listNodes(spaceId, currentFolderId),
          currentFolderId ? nodesApi.getBreadcrumb(currentFolderId) : Promise.resolve<BreadcrumbItem[]>([]),
        ]);
        if (cancelled) return;
        setChildren(childNodes);
        setBreadcrumbItems(crumb);
        setLoadState('loaded');
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [activeSpaceId, currentFolderId, reloadToken]);

  // Follows the server-side phase of every upload that has been handed over (Screens.md Screen 6's
  // "working" state). Polling, not a socket: the backend is one process that can idle-sleep on a
  // free tier (ARCHITECTURE.md §9), and a poll survives that where a held connection wouldn't.
  useEffect(() => {
    const isTracking = uploads.some((u) => u.status === 'waiting' || u.status === 'working');
    if (!isTracking) return;
    const interval = window.setInterval(() => {
      jobsApi
        .listJobs()
        .then((jobs: Job[]) => {
          let anyFinished = false;
          /**
           * What to say about it, collected here and announced after the state update rather than inside it
           * (DESIGN.md §4.10 "Notifications"). Inside the updater it would fire twice under StrictMode's
           * double-invoked render, which is exactly the class of bug a toast makes visible.
           *
           * The tray and the activity panel report every one of these regardless — this is only about whether
           * it also interrupts, which is what the preference is worded as.
           */
          const announce: { text: string; danger: boolean }[] = [];
          setUploads((prev) => {
            let changed = false;
            const next = prev.map((u) => {
              const jobId = jobIdByUploadIdRef.current.get(u.id);
              const job = jobId ? jobs.find((j) => j.id === jobId) : undefined;
              if (!job) return u;
              const status = jobStatusToUploadStatus(job.status);
              if (status === u.status) return u;
              changed = true;
              if (status === 'finished' || status === 'failed') anyFinished = true;
              /**
               * The holding area is settled here as well as the tray, because these two outcomes are where an
               * upload stops being unfinished. A finished one is forgotten outright; a failed one keeps its
               * entry so a reload still reports it, which is the whole reason the server no longer keeps a row
               * for the file (ARCHITECTURE.md §3 "Write").
               */
              if (status === 'finished') {
                void forgetOffline(indexedDbUploadStore, u.id).catch(() => {});
              } else if (status === 'failed') {
                void markHeld(indexedDbUploadStore, u.id, {
                  phase: 'failed',
                  errorMessage: job.error ?? undefined,
                }).catch(() => {});
              }
              if (status === 'finished' && preferences.notifyUploadFinished === 'toast') {
                announce.push({ text: `"${u.name}" is safely stored.`, danger: false });
              }
              if (status === 'failed' && preferences.notifyUploadFailed === 'toast') {
                announce.push({
                  // "Nothing was stored" rather than "retry it from the activity panel": a failed upload leaves
                  // no file behind at all now (ARCHITECTURE.md §3 "Write"), and whether it can be sent again
                  // from here depends on whether this browser still has the bytes.
                  text: `"${u.name}" didn't finish, and nothing was stored. The tray says why.`,
                  danger: true,
                });
              }
              return { ...u, status, errorMessage: job.error ?? undefined, updatedAt: job.updatedAt };
            });
            // Returning `prev` unchanged keeps this effect (and its interval) from restarting on
            // every poll, which a fresh array reference would otherwise trigger.
            return changed ? next : prev;
          });
          for (const item of announce) showToast(item.text, item.danger ? 'danger' : 'success');
          if (anyFinished) {
            setReloadToken((t) => t + 1);
            void refreshSpaces().catch(() => {});
          }
        })
        .catch(() => {
          // Best-effort polling only.
        });
    }, 4000);
    return () => window.clearInterval(interval);
  }, [uploads, refreshSpaces, showToast, preferences.notifyUploadFinished, preferences.notifyUploadFailed]);

  /**
   * The near-allowance note (DESIGN.md §4.10).
   *
   * Fires at the same 85% the allowance bar turns amber at (`components/QuotaBar.tsx`) rather than introducing
   * a threshold of its own — a notification arriving at a different point from the bar changing colour would
   * make two signals out of one fact.
   *
   * Once per crossing, not once per render: the ref is what stops an upload finishing every few seconds from
   * producing a queue of identical toasts, and clearing it on the way back down is what lets the note happen
   * again after the member frees some room. "One-off" is what the preference's help text promises.
   */
  const nearQuotaAnnouncedRef = useRef(false);
  useEffect(() => {
    if (preferences.notifyNearQuota === 'off' || quotaBytes <= 0) return;
    const ratio = usedBytes / quotaBytes;
    if (ratio < 0.85) {
      nearQuotaAnnouncedRef.current = false;
      return;
    }
    if (nearQuotaAnnouncedRef.current) return;
    nearQuotaAnnouncedRef.current = true;
    showToast(
      ratio >= 1
        ? `You have used all ${formatBytes(quotaBytes)} of your allowance. Delete something, or empty your trash, to make room.`
        : `You have used ${Math.round(ratio * 100)}% of your ${formatBytes(quotaBytes)} allowance.`,
      // `neutral` at 85%, not `danger`: DESIGN.md §5 asks quota to be "visible, not punitive", and nothing has
      // gone wrong yet. At or over the limit it genuinely has, and the toast says what to do about it.
      ratio >= 1 ? 'danger' : 'neutral',
    );
  }, [usedBytes, quotaBytes, preferences.notifyNearQuota, showToast]);

  function patchUpload(uploadId: string, changes: Partial<UploadItem>) {
    setUploads((prev) =>
      prev.map((u) => (u.id === uploadId ? { ...u, ...changes, updatedAt: new Date().toISOString() } : u)),
    );
  }

  /**
   * Writes one unfinished upload into this browser's holding area, so a reload can pick it up again
   * (`lib/offlineUploadQueue.ts`, DESIGN.md §4.3).
   *
   * Best-effort throughout, and that is deliberate rather than lazy: this is a *safety net* over an upload
   * that is about to start anyway. A browser with no IndexedDB, or one that refuses the write because the
   * disk is full, should still be able to upload the file — it just won't survive a refresh. The offline
   * path is the one case where the write is load-bearing, and it reports its own failure below, because
   * there the entry is the only thing that would ever send the file.
   */
  const holdUpload = useCallback(
    (item: { id: string; name: string; file: File; spaceId: string; parentId: string | null }, onConflict: uploadApi.UploadConflictPolicy) => {
      if (!offlineQueueAvailable()) return;
      void enqueueOffline(indexedDbUploadStore, {
        id: item.id,
        file: item.file,
        name: item.name,
        spaceId: item.spaceId,
        parentId: item.parentId,
        ownerUserId: user.id,
        queuedAt: Date.now(),
        phase: 'sending',
        onConflict,
      }).catch(() => {});
    },
    [user.id],
  );

  /**
   * Starts one transfer and settles when the server has taken the bytes (or refused them).
   *
   * It resolves/rejects as well as driving the tray because the offline queue needs to know the outcome
   * to decide whether to keep an entry for another try (`lib/offlineUploadQueue.ts` `drain`). Callers that
   * only want the tray behaviour must still handle the rejection — the UI state is already set by
   * `onFailed`, so swallowing it there is correct, but a floating rejection would not be (AGENTS.md §7).
   *
   * `parentId` is a parameter rather than closed over: a queued upload carries the folder it was chosen
   * in, which may not be the folder being viewed when the connection returns.
   *
   * Every state change is mirrored into the holding area as well as into the tray, because after a reload
   * that mirror *is* the tray (see the restore effect below).
   */
  const startTransfer = useCallback(
    (
      uploadId: string,
      file: File,
      spaceId: string,
      parentId: string | null,
      onConflict: uploadApi.UploadConflictPolicy = 'reject',
      resume = false,
    ): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        const handle = uploadApi.startUpload({
          file,
          spaceId,
          parentId,
          onConflict,
          resume,
          onProgress: (sent, total) => {
            setUploads((prev) =>
              prev.map((u) =>
                u.id === uploadId && u.status === 'uploading'
                  ? { ...u, progress: total > 0 ? Math.round((sent / total) * 100) : 0 }
                  : u,
              ),
            );
          },
          onAccepted: (accepted) => {
            if (accepted) jobIdByUploadIdRef.current.set(uploadId, accepted.jobId);
            // The bytes are in, so the local copy has nothing left to do — a resume has nothing to send —
            // and it stops occupying the member's disk while the pool does its work.
            void releaseBytes(indexedDbUploadStore, uploadId, accepted?.jobId).catch(() => {});
            filesByUploadIdRef.current.delete(uploadId);
            // The server takes over from here. The phase changes, the bar goes indeterminate, and the
            // folder gains a `pending` row.
            patchUpload(uploadId, { status: 'working', progress: 100, retryable: false });
            setReloadToken((t) => t + 1);
            void refreshSpaces().catch(() => {});
            resolve();
          },
          onFailed: (refusal) => {
            handlesByUploadIdRef.current.delete(uploadId);
            if (refusal.code === 'QUOTA_EXCEEDED') {
              patchUpload(uploadId, {
                status: 'refused',
                requiredBytes: refusal.requiredBytes ?? file.size,
                remainingBytes: refusal.remainingBytes ?? 0,
                quotaScope: refusal.scope ?? 'account',
                errorMessage: refusal.message,
              });
            } else if (refusal.code === 'NAME_TAKEN') {
              // A question rather than a failure: the tray offers Replace, which sends the same file
              // again with the conflict policy set (DESIGN.md §4.6).
              patchUpload(uploadId, {
                status: 'name-taken',
                existingIsFile: refusal.existingIsFile ?? true,
                errorMessage: refusal.message,
              });
            } else {
              patchUpload(uploadId, { status: 'failed', errorMessage: refusal.message });
            }
            /**
             * A refusal and an unanswered question are **not** carried across a reload; a failure is.
             *
             * Both of the first two are answered before a byte is accepted, so the server is holding
             * nothing, and both are questions put to the person who is sitting there — restoring
             * "something of that name is already here" hours later, with the file still on their own disk
             * to drop again, would be picking up a conversation nobody is having. A failure is different:
             * it happened *to* them, possibly while the tab was shut, and this product has no email.
             */
            if (refusal.code === 'QUOTA_EXCEEDED' || refusal.code === 'NAME_TAKEN') {
              void forgetOffline(indexedDbUploadStore, uploadId).catch(() => {});
            } else {
              void markHeld(indexedDbUploadStore, uploadId, {
                phase: 'failed',
                errorMessage: refusal.message,
              }).catch(() => {});
            }
            reject(new Error(refusal.message));
          },
        });
        handlesByUploadIdRef.current.set(uploadId, handle);
      }),
    [refreshSpaces],
  );

  const handleFilesSelected = useCallback(
    (files: File[]) => {
      if (!activeSpaceId) return;
      setTrayCollapsed(false);
      files.forEach((file) => {
        const id = crypto.randomUUID();
        filesByUploadIdRef.current.set(id, file);
        spaceByUploadIdRef.current.set(id, activeSpaceId);
        parentByUploadIdRef.current.set(id, currentFolderId);

        // Offline, the file is kept in this browser and sent when the connection comes back
        // (Architecture.md §2 "queues uploads"). If this browser can't hold it, the honest answer is to
        // refuse now rather than to promise an upload that would be lost on the next reload.
        const holdForLater = !online && offlineQueueAvailable();
        setUploads((prev) => [
          ...prev,
          {
            id,
            name: file.name,
            sizeBytes: file.size,
            status: holdForLater ? 'queued' : 'uploading',
            progress: 0,
            updatedAt: new Date().toISOString(),
          },
        ]);

        if (holdForLater) {
          void enqueueOffline(indexedDbUploadStore, {
            id,
            file,
            spaceId: activeSpaceId,
            parentId: currentFolderId,
            ownerUserId: user.id,
            queuedAt: Date.now(),
          }).catch(() => {
            patchUpload(id, {
              status: 'failed',
              errorMessage: "This file couldn't be held for later. Try again once you're back online.",
            });
          });
          return;
        }

        // Held before it starts, so a refresh a second later still finds it (DESIGN.md §4.3).
        holdUpload({ id, name: file.name, file, spaceId: activeSpaceId, parentId: currentFolderId }, 'reject');
        // The tray already reports the outcome via onFailed; this catch only stops the rejection from
        // floating (AGENTS.md §7).
        void startTransfer(id, file, activeSpaceId, currentFolderId).catch(() => {});
      });
    },
    [activeSpaceId, currentFolderId, holdUpload, online, startTransfer, user.id],
  );

  /**
   * A dropped or picked **folder** (DESIGN.md §4.7).
   *
   * A browser hands a directory over as a flat list of files, each carrying its own relative path in
   * `webkitRelativePath` — `Holiday/2024/IMG_0431.jpg`. So the tree has to be created before any bytes can
   * be reserved, and it is created once per distinct folder rather than once per file: `ensureFolderPath`
   * resolves a whole path in one request and is idempotent, so two hundred photos in six folders cost six
   * calls instead of twelve hundred (ARCHITECTURE.md §10 — this is a free-tier database).
   *
   * Failures are per-folder rather than fatal. If one path can't be made (a file already holds one of the
   * names), the files under it are reported and the rest of the drop still goes up — a folder upload that
   * abandoned everything because of one collision would be the worst of both behaviours.
   */
  const handleFolderSelected = useCallback(
    async (files: File[]) => {
      if (!activeSpaceId) return;
      setTrayCollapsed(false);

      /** Relative directory → the files directly inside it. `''` is the folder being dropped into. */
      const byDirectory = new Map<string, File[]>();
      for (const file of files) {
        const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
        const segments = relative.split('/').filter(Boolean);
        // The last segment is the file itself; everything before it is the directory to create.
        const directory = segments.slice(0, -1).join('/');
        const existing = byDirectory.get(directory);
        if (existing) existing.push(file);
        else byDirectory.set(directory, [file]);
      }

      for (const [directory, directoryFiles] of byDirectory) {
        let parentId = currentFolderId;
        if (directory) {
          try {
            const leaf = await nodesApi.ensureFolderPath(activeSpaceId, currentFolderId, directory.split('/'));
            parentId = leaf.id;
          } catch (err) {
            showToast(`Couldn't make the folder "${directory}": ${errorMessage(err)}`, 'danger');
            continue;
          }
        }

        for (const file of directoryFiles) {
          const id = crypto.randomUUID();
          // The path, not just the name: in a tray of forty photos called `IMG_0431.jpg`, the folder is
          // the only thing that tells them apart.
          const name = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          filesByUploadIdRef.current.set(id, file);
          spaceByUploadIdRef.current.set(id, activeSpaceId);
          parentByUploadIdRef.current.set(id, parentId);
          setUploads((prev) => [
            ...prev,
            {
              id,
              name,
              sizeBytes: file.size,
              status: 'uploading',
              progress: 0,
              updatedAt: new Date().toISOString(),
            },
          ]);
          // The path is carried into the holding area too, because `file.name` cannot give it back and a
          // restored row labelled `IMG_0431.jpg` would be indistinguishable from thirty-nine others.
          holdUpload({ id, name, file, spaceId: activeSpaceId, parentId }, 'reject');
          void startTransfer(id, file, activeSpaceId, parentId).catch(() => {});
        }
      }

      setReloadToken((t) => t + 1);
    },
    [activeSpaceId, currentFolderId, holdUpload, showToast, startTransfer],
  );

  /**
   * **Puts back the uploads a reload interrupted** (DESIGN.md §4.3, `lib/offlineUploadQueue.ts`).
   *
   * Until this existed, an upload lived only in React state and in a `Map<string, File>` held in a ref, so
   * a refresh — mis-clicked, or a crash, or a navigation away and back — destroyed the transfer, cleared
   * the tray as if nothing had been happening, and left the reservation on the server to be swept a day
   * later. Nothing in the product said the upload was gone.
   *
   * What is done about each entry depends only on its phase, and the three answers are genuinely different:
   * a transfer that was running is **resumed** from the offset the server already has; one whose bytes had
   * all arrived is only **followed**, because re-sending it would store the file twice; and one that failed
   * is **shown**, because this product has no email and the tray is the only place anybody finds out.
   *
   * Runs once per member rather than on every render — the ref, not the dependency list, is what guarantees
   * that, because `startTransfer` is a new identity whenever `refreshSpaces` is. Resuming an upload twice
   * would be two tus sessions writing to one reservation.
   */
  const restoredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!offlineQueueAvailable() || restoredRef.current === user.id) return;
    restoredRef.current = user.id;
    let cancelled = false;

    async function restore() {
      const held = await heldFor(indexedDbUploadStore, user.id).catch(() => []);
      // `offline` entries are the drain effect's business below; sending them is a matter of connectivity
      // rather than of restoring anything.
      const interrupted = held.filter((entry) => entry.phase !== 'offline');
      if (cancelled || interrupted.length === 0) return;

      setUploads((prev) => {
        const known = new Set(prev.map((u) => u.id));
        const rows: UploadItem[] = interrupted
          .filter((entry) => !known.has(entry.id))
          .map((entry) => ({
            id: entry.id,
            name: entry.name,
            sizeBytes: entry.sizeBytes,
            status: entry.phase === 'failed' ? 'failed' : entry.phase === 'sending' ? 'uploading' : 'working',
            // A resumed transfer reports its real offset on its first progress event; starting the bar at
            // zero for that moment is honest, where guessing a percentage would not be.
            progress: entry.phase === 'handed-over' ? 100 : 0,
            errorMessage: entry.errorMessage,
            // Retry needs the bytes, and they are given back at hand-over. A button that cannot do what it
            // says is worse than no button (Screens.md Screen 6's argument for the batch controls).
            retryable: entry.bytesHeld !== false,
            updatedAt: new Date(entry.queuedAt).toISOString(),
          }));
        return rows.length > 0 ? [...prev, ...rows] : prev;
      });
      setTrayCollapsed(false);

      for (const entry of interrupted) {
        if (cancelled) return;
        spaceByUploadIdRef.current.set(entry.id, entry.spaceId);
        parentByUploadIdRef.current.set(entry.id, entry.parentId);
        // Deliberately not registered when the bytes have been given back: the placeholder is a real `File`
        // of zero length, and handing that to a retry would upload an empty file over a good one.
        if (entry.bytesHeld !== false) filesByUploadIdRef.current.set(entry.id, entry.file);

        if (entry.phase === 'handed-over') {
          if (entry.jobId) jobIdByUploadIdRef.current.set(entry.id, entry.jobId);
          continue;
        }
        if (entry.phase === 'failed') continue;

        await startTransfer(entry.id, entry.file, entry.spaceId, entry.parentId, entry.onConflict, true).catch(
          () => {},
        );
      }
    }

    void restore().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [startTransfer, user.id]);

  /**
   * Sends whatever this member has queued while offline, and reports what became of it.
   *
   * Runs on mount as well as on every reconnect: a queue outlives the tab it was filled in, so entries
   * from a previous session are put back in the tray before being sent. Scoped to `user.id` throughout —
   * a shared browser can hold a queue belonging to somebody who is no longer signed in, and sending their
   * file under this session would file it in the wrong person's vault.
   *
   * The work lives inside the effect rather than in a `useCallback` above it, matching the other loaders
   * on this page: nothing then calls setState synchronously in an effect body
   * (react-hooks/set-state-in-effect, and https://react.dev/learn/you-might-not-need-an-effect).
   */
  useEffect(() => {
    if (!online || !offlineQueueAvailable()) return;
    let cancelled = false;

    async function drainQueue() {
      const pending = await queuedFor(indexedDbUploadStore, user.id).catch(() => []);
      if (cancelled || pending.length === 0) return;

      setUploads((prev) => {
        const known = new Set(prev.map((u) => u.id));
        const restored = pending
          .filter((entry) => !known.has(entry.id))
          .map((entry) => ({
            id: entry.id,
            name: entry.file.name,
            sizeBytes: entry.file.size,
            status: 'queued' as const,
            progress: 0,
            updatedAt: new Date(entry.queuedAt).toISOString(),
          }));
        return restored.length > 0 ? [...prev, ...restored] : prev;
      });

      const report = await drainOffline(indexedDbUploadStore, user.id, async (entry) => {
        filesByUploadIdRef.current.set(entry.id, entry.file);
        spaceByUploadIdRef.current.set(entry.id, entry.spaceId);
        parentByUploadIdRef.current.set(entry.id, entry.parentId);
        patchUpload(entry.id, { status: 'uploading', progress: 0 });
        await startTransfer(entry.id, entry.file, entry.spaceId, entry.parentId);
      });

      if (cancelled) return;
      for (const outcome of report.outcomes) {
        // `retry` needs nothing said: startTransfer's onFailed already put a reason on the row, and the
        // entry stays queued for the next reconnect.
        if (outcome.result === 'abandoned') {
          patchUpload(outcome.id, { status: 'failed', errorMessage: outcome.message });
        }
      }
    }

    void drainQueue().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [online, startTransfer, user.id]);

  // Full-window drag target so dropping a file anywhere in the browser opens the tray.
  useEffect(() => {
    let counter = 0;
    function hasFiles(event: DragEvent) {
      return Array.from(event.dataTransfer?.types ?? []).includes('Files');
    }
    function onDragEnter(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      counter += 1;
      setIsDraggingOverWindow(true);
    }
    function onDragOver(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
    }
    function onDragLeave() {
      counter = Math.max(counter - 1, 0);
      if (counter === 0) setIsDraggingOverWindow(false);
    }
    function onDrop(event: DragEvent) {
      event.preventDefault();
      counter = 0;
      setIsDraggingOverWindow(false);
      const transfer = event.dataTransfer;
      if (!transfer) return;
      // Read before anything awaits — the item list is invalidated once this handler yields
      // (`lib/dropEntries.ts`). A dropped folder goes down the folder path, which creates the tree first.
      void readDroppedContents(transfer)
        .then(({ files, hasDirectories }) => {
          if (files.length === 0) return;
          if (hasDirectories) void handleFolderSelected(files);
          else handleFilesSelected(files);
        })
        .catch(() => {
          showToast("That drop couldn't be read. Try the Upload button instead.", 'danger');
        });
    }
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleFilesSelected, handleFolderSelected, showToast]);

  function handlePauseUpload(id: string) {
    handlesByUploadIdRef.current.get(id)?.pause();
    patchUpload(id, { status: 'paused' });
  }

  function handleResumeUpload(id: string) {
    handlesByUploadIdRef.current.get(id)?.resume();
    patchUpload(id, { status: 'uploading' });
  }

  /**
   * Removes a row from the tray, and with it whatever that row was still holding.
   *
   * *There used to be a third thing to clean up here* — an `error` node the server left behind for a failed
   * upload, which "Remove" had to delete or the reminder would go and the thing it reminded them about would
   * stay, sitting in the folder holding the name. A failed upload leaves no node now (ARCHITECTURE.md §3
   * "Write"), so the only server-side state a row can hold is a live reservation, and terminating the
   * transfer is what gives that back.
   */
  function handleCancelUpload(id: string) {
    // Terminating tells the server to release the allowance it reserved, so a cancelled upload
    // doesn't keep charging the member for bytes that never arrived.
    void handlesByUploadIdRef.current.get(id)?.cancel().catch(() => {});

    handlesByUploadIdRef.current.delete(id);
    filesByUploadIdRef.current.delete(id);
    jobIdByUploadIdRef.current.delete(id);
    spaceByUploadIdRef.current.delete(id);
    parentByUploadIdRef.current.delete(id);
    // And out of the holding area, or a reload would put back an upload the member has just stopped —
    // which is also what stops a cancelled offline entry going up on the next reconnect.
    void forgetOffline(indexedDbUploadStore, id).catch(() => {});
    setUploads((prev) => prev.filter((u) => u.id !== id));
    void refreshSpaces().catch(() => {});
  }

  function resend(id: string, onConflict: uploadApi.UploadConflictPolicy) {
    const file = filesByUploadIdRef.current.get(id);
    const spaceId = spaceByUploadIdRef.current.get(id) ?? activeSpaceId;
    if (!file || !spaceId) return;
    const parentId = parentByUploadIdRef.current.get(id) ?? currentFolderId;
    const name = uploads.find((u) => u.id === id)?.name ?? file.name;
    patchUpload(id, {
      status: 'uploading',
      progress: 0,
      errorMessage: undefined,
      existingIsFile: undefined,
      retryable: true,
    });
    // Re-held rather than patched: a refusal or an unanswered question is dropped from the holding area
    // when it happens, so by the time one of them is answered there may be no entry to move.
    holdUpload({ id, name, file, spaceId, parentId }, onConflict);
    void startTransfer(id, file, spaceId, parentId, onConflict).catch(() => {});
  }

  function handleRetryUpload(id: string) {
    resend(id, 'reject');
  }

  /**
   * The batch controls (DESIGN.md §4.7).
   *
   * Each is the per-row action applied across the tray, and each is deliberately built out of that action
   * rather than a second mechanism — a "pause all" that paused differently from Pause would eventually
   * diverge from it. Snapshotted with a filter first, because the handlers mutate `uploads`.
   */
  function handlePauseAll() {
    uploads.filter((u) => u.status === 'uploading').forEach((u) => handlePauseUpload(u.id));
  }

  function handleResumeAll() {
    uploads.filter((u) => u.status === 'paused').forEach((u) => handleResumeUpload(u.id));
  }

  function handleCancelAll() {
    uploads
      .filter(
        (u) =>
          u.status === 'uploading' || u.status === 'paused' || u.status === 'waiting' || u.status === 'queued',
      )
      .forEach((u) => handleCancelUpload(u.id));
  }

  function handleRetryAllFailed() {
    uploads.filter((u) => u.status === 'failed' && u.retryable !== false).forEach((u) => handleRetryUpload(u.id));
  }

  /**
   * The member chose Replace on a name clash. Same file, same folder, one flag different — the server
   * puts what is there into the trash and takes this one in its place (DESIGN.md §4.6).
   *
   * The folder is reloaded afterwards by the usual `onAccepted` path, so the row that was replaced
   * disappears from the listing and reappears in Trash without anything special here.
   */
  function handleReplaceUpload(id: string) {
    resend(id, 'replace');
  }

  /**
   * The other answer to a name clash: this is a different file that happens to share a name, so it lands
   * beside the existing one with a number appended (DESIGN.md §4.7). Nothing is superseded.
   */
  function handleKeepBothUpload(id: string) {
    resend(id, 'keepBoth');
  }

  function triggerFilePicker() {
    hiddenInputRef.current?.click();
  }

  function triggerFolderPicker() {
    hiddenFolderInputRef.current?.click();
  }

  const visibleRows = useMemo(() => {
    const filtered = filterValue.trim()
      ? children.filter((n) => n.name.toLowerCase().includes(filterValue.trim().toLowerCase()))
      : children;
    return sortNodes(filtered, sortField, sortDirection);
  }, [children, filterValue, sortField, sortDirection]);

  const newFolderSiblingNames = useMemo(() => children.map((n) => n.name), [children]);

  const renameSiblingNames = useMemo(() => {
    if (!renameTarget) return [];
    return children.filter((n) => n.id !== renameTarget.id).map((n) => n.name);
  }, [children, renameTarget]);

  const moveInfo = useMemo(() => {
    if (!moveTarget) return null;
    if (moveTarget.kind === 'single') {
      return { currentParentId: moveTarget.node.parentId, itemLabel: `"${moveTarget.node.name}"` };
    }
    return { currentParentId: currentFolderId, itemLabel: `${moveTarget.ids.length} items` };
  }, [moveTarget, currentFolderId]);

  const moveExcludedIds = useMemo(() => {
    if (!moveTarget) return new Set<string>();
    return moveTarget.kind === 'single' ? new Set([moveTarget.node.id]) : new Set(moveTarget.ids);
  }, [moveTarget]);

  const activityEntries = useMemo<ActivityEntry[]>(() => {
    return uploads
      .filter((u) => u.status !== 'refused')
      .map((u): ActivityEntry => {
        const updatedAt = u.updatedAt ?? new Date().toISOString();
        switch (u.status) {
          case 'uploading':
            return { id: u.id, fileName: u.name, phase: 'in-progress', statusLabel: 'Uploading', progress: u.progress, updatedAt };
          case 'paused':
            return { id: u.id, fileName: u.name, phase: 'in-progress', statusLabel: 'Paused', updatedAt };
          case 'working':
            return {
              id: u.id,
              fileName: u.name,
              phase: 'in-progress',
              statusLabel: 'Saving to your vault',
              indeterminate: true,
              updatedAt,
            };
          case 'finished':
            return { id: u.id, fileName: u.name, phase: 'finished', statusLabel: 'Done', updatedAt };
          case 'failed':
            return {
              id: u.id,
              fileName: u.name,
              phase: 'failed',
              statusLabel: 'Failed',
              errorMessage: u.errorMessage,
              retryable: u.retryable,
              updatedAt,
            };
          case 'waiting':
          default:
            return { id: u.id, fileName: u.name, phase: 'in-progress', statusLabel: 'Waiting to start', updatedAt };
        }
      });
  }, [uploads]);

  const hasUnseenFailure = uploads.some((u) => u.status === 'failed' && !seenFailureIds.has(u.id));

  function goToFolder(id: string | null) {
    setCurrentFolderId(id);
    setLoadState('loading');
    setFilterValue('');
    setSelectedIds(new Set());
  }

  function handleSelectSpace(spaceId: string) {
    if (spaceId === activeSpaceId) return;
    setSelectedSpaceId(spaceId);
    goToFolder(null);
  }

  function handleHeaderSort(field: SortField) {
    if (field === sortField) {
      setSortOverride({ field, direction: sortDirection === 'asc' ? 'desc' : 'asc' });
    } else {
      setSortOverride({ field, direction: defaultDirectionFor(field) });
    }
  }

  function handleToggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleToggleSelectAll() {
    const visibleIds = visibleRows.map((n) => n.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      visibleIds.forEach((id) => (allSelected ? next.delete(id) : next.add(id)));
      return next;
    });
  }

  function handleRetryLoad() {
    setReloadToken((t) => t + 1);
  }

  /**
   * Does the delete. Split out from the dialog's confirm handler because the dialog is now optional
   * (DESIGN.md §4.10, "Ask before deleting") — with it turned off this is what the button calls directly, and
   * having one function do the work means the two routes cannot come to mean different things.
   *
   * `target` is passed rather than read from state: with no dialog, nothing has been put in state to read.
   */
  async function performDelete(target: NonNullable<ActionTarget>) {
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      if (target.kind === 'single') {
        await nodesApi.deleteNode(target.node.id);
      } else {
        await nodesApi.bulkDelete(target.ids);
      }
      const label =
        target.kind === 'bulk' ? `Deleted ${target.ids.length} items` : `Deleted "${target.node.name}"`;
      setSelectedIds(new Set());
      setDialogSubmitting(false);
      setDeleteTarget(null);
      setReloadToken((t) => t + 1);
      await refreshSpaces().catch(() => []);
      // The toast carries the undo route in both cases, and it is the *only* feedback when the confirmation
      // is switched off — which is what makes switching it off reasonable rather than reckless: the trash is
      // the safeguard (DESIGN.md §4.6), and the member is told where the thing went.
      showToast(`${label} — you can restore it from Trash.`);
    } catch (err) {
      setDialogSubmitting(false);
      setDialogError(errorMessage(err));
      if (preferences.confirmBeforeDelete === 'off') showToast(errorMessage(err), 'danger');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    await performDelete(deleteTarget);
  }

  function handleCancelDelete() {
    if (dialogSubmitting) return;
    setDeleteTarget(null);
    setDialogError(null);
  }

  /**
   * Whether a delete stops to ask (DESIGN.md §4.10).
   *
   * Off is safe **because the trash exists, and only because of that**. §4.6's own words are that "a
   * confirmation asks you to be sure, where a trash lets you be wrong, and only one of those survives a
   * mis-click" — so the confirmation is the weaker of the two safeguards, and a member who deletes a lot may
   * reasonably decline the one that costs a click while keeping the one that recovers the file.
   *
   * It governs this act only. Deleting for good and emptying the trash (`pages/Trash.tsx`) always ask,
   * whatever this is set to: those are the irreversible ones, and a preference that could switch off the last
   * warning in front of them is exactly the shape of thing ARCHITECTURE.md §11 refuses for `replicaCount`.
   */
  const confirmsDeletes = preferences.confirmBeforeDelete !== 'off';

  function openDeleteSingle(node: FileNode) {
    setRenameTarget(null);
    setMoveTarget(null);
    setDialogError(null);
    setDeleteDescendantCount(null);
    if (!confirmsDeletes) {
      void performDelete({ kind: 'single', node });
      return;
    }
    setDeleteTarget({ kind: 'single', node });
    if (node.type === 'folder' && activeSpaceId) {
      void countDescendants(activeSpaceId, node.id).then(setDeleteDescendantCount);
    }
  }

  function openDeleteBulk() {
    setRenameTarget(null);
    setMoveTarget(null);
    setDialogError(null);
    setDeleteDescendantCount(null);
    const target: NonNullable<ActionTarget> = { kind: 'bulk', ids: Array.from(selectedIds) };
    if (!confirmsDeletes) {
      void performDelete(target);
      return;
    }
    setDeleteTarget(target);
  }

  function openRename(node: FileNode) {
    setMoveTarget(null);
    setDeleteTarget(null);
    setDialogError(null);
    setRenameTarget(node);
  }

  async function handleRenameSubmit(newName: string) {
    if (!renameTarget) return;
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      await nodesApi.renameNode(renameTarget.id, newName);
      setDialogSubmitting(false);
      setRenameTarget(null);
      setReloadToken((t) => t + 1);
      showToast(`Renamed to "${newName}"`);
    } catch (err) {
      setDialogSubmitting(false);
      setDialogError(errorMessage(err));
    }
  }

  function handleCancelRename() {
    if (dialogSubmitting) return;
    setRenameTarget(null);
    setDialogError(null);
  }

  function loadMoveFolders() {
    if (!activeSpaceId) return;
    void nodesApi
      .listAllFolders(activeSpaceId)
      .then(setMoveFolders)
      .catch(() => setMoveFolders([]));
  }

  function openMove(node: FileNode) {
    setRenameTarget(null);
    setDeleteTarget(null);
    setDialogError(null);
    setMoveTarget({ kind: 'single', node });
    loadMoveFolders();
  }

  function openBulkMove() {
    setRenameTarget(null);
    setDeleteTarget(null);
    setDialogError(null);
    setMoveTarget({ kind: 'bulk', ids: Array.from(selectedIds) });
    loadMoveFolders();
  }

  async function handleMoveSubmit(targetId: string | null) {
    if (!moveTarget || !activeSpaceId) return;
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      if (moveTarget.kind === 'single') {
        await nodesApi.moveNode(moveTarget.node.id, activeSpaceId, targetId);
      } else {
        await nodesApi.bulkMove(moveTarget.ids, activeSpaceId, targetId);
      }
      const count = moveTarget.kind === 'bulk' ? moveTarget.ids.length : 1;
      setSelectedIds(new Set());
      setDialogSubmitting(false);
      setMoveTarget(null);
      setReloadToken((t) => t + 1);
      showToast(count > 1 ? `Moved ${count} items` : 'Moved');
    } catch (err) {
      setDialogSubmitting(false);
      setDialogError(errorMessage(err));
    }
  }

  function handleCancelMove() {
    if (dialogSubmitting) return;
    setMoveTarget(null);
    setDialogError(null);
  }

  async function handleCreateFolder(name: string) {
    if (!activeSpaceId) return;
    try {
      await nodesApi.createFolder(activeSpaceId, currentFolderId, name);
      setNewFolderOpen(false);
      setReloadToken((t) => t + 1);
      showToast(`Created "${name}"`);
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    }
  }

  // ── Spaces (DESIGN.md §3) ──────────────────────────────────────────────

  function openCreateSpace() {
    setSpaceBeingEdited(null);
    setDialogError(null);
    setSpaceDialogOpen(true);
  }

  function openEditSpace(space: Space) {
    setSpaceBeingEdited(space);
    setDialogError(null);
    setSpaceDialogOpen(true);
  }

  async function handleSpaceSubmit(values: { name: string; allowanceBytes: number | null }) {
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      if (spaceBeingEdited) {
        await spacesApi.updateSpace(spaceBeingEdited.id, values);
      } else {
        const created = await spacesApi.createSpace(values.name, values.allowanceBytes);
        handleSelectSpace(created.id);
      }
      await refreshSpaces();
      setDialogSubmitting(false);
      setSpaceDialogOpen(false);
      showToast(spaceBeingEdited ? `Saved "${values.name}"` : `Created "${values.name}"`);
    } catch (err) {
      setDialogSubmitting(false);
      setDialogError(errorMessage(err));
    }
  }

  async function handleConfirmDeleteSpace() {
    if (!spaceDeleteTarget) return;
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      await spacesApi.deleteSpace(spaceDeleteTarget.id);
      await refreshSpaces();
      // No need to choose a replacement: `activeSpaceId` only ever returns a space that is really in the
      // list, so a deleted one falls through to their first automatically. The folder still has to be reset,
      // because the one being shown belonged to the space that has gone.
      if (spaceDeleteTarget.id === activeSpaceId) goToFolder(null);
      setDialogSubmitting(false);
      const name = spaceDeleteTarget.name;
      setSpaceDeleteTarget(null);
      showToast(`Deleted "${name}"`);
    } catch (err) {
      setDialogSubmitting(false);
      setDialogError(errorMessage(err));
    }
  }

  function handleActivityClick() {
    setActivityPanelOpen(true);
    setSeenFailureIds((prev) => {
      const next = new Set(prev);
      uploads.forEach((u) => {
        if (u.status === 'failed') next.add(u.id);
      });
      return next;
    });
  }

  /**
   * Download, for a file or a folder.
   *
   * A folder becomes one streaming zip (DESIGN.md §4.8) — the same act from the member's side, which is why
   * it is the same button and the same handler rather than a separate "Export" concept.
   */
  function handleDownload(node: FileNode) {
    if (node.type === 'folder') {
      downloadApi.downloadFolder(node.id);
      return;
    }
    const unavailable = downloadApi.downloadUnavailableReason(node);
    if (unavailable) {
      showToast(unavailable, 'danger');
      return;
    }
    downloadApi.downloadNode(node.id);
  }

  /** Whether clicking this file's name should open a preview rather than download it (DESIGN.md §4.8). */
  const canPreview = useCallback(
    (node: FileNode) => downloadApi.previewKindFor(node, user.previewMaxBytes) !== null,
    [user.previewMaxBytes],
  );

  /**
   * Copying a node (DESIGN.md §4.8).
   *
   * The reply is `202` and the toast says so: the rows exist by the time it returns but the bytes are still
   * being written, because a copy is a real re-upload through the queue. Saying "copied" would be a lie
   * that a member acts on by closing the tab.
   */
  async function handleCopy(node: FileNode) {
    try {
      const outcome = await nodesApi.copyNode(node.id);
      setReloadToken((t) => t + 1);
      await refreshSpaces().catch(() => []);
      const skipped =
        outcome.skipped > 0
          ? ` ${outcome.skipped} file${outcome.skipped === 1 ? '' : 's'} that never finished uploading were left out.`
          : '';
      showToast(
        outcome.files === 0
          ? `Copied "${node.name}" — it was empty.`
          : `Copying "${node.name}" — ${outcome.files} file${outcome.files === 1 ? '' : 's'} on the way.${skipped}`,
      );
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    }
  }

  /**
   * Starring, applied optimistically.
   *
   * The one place in this page where that is right: it is a single boolean the member is toggling on their
   * own row, the round trip is the only thing between the click and the star lighting up, and a failure puts
   * it straight back with the reason. Everything else here reloads, because everything else changes the tree.
   */
  async function handleToggleStar(node: FileNode) {
    const starred = node.starredAt === null;
    setChildren((prev) =>
      prev.map((n) => (n.id === node.id ? { ...n, starredAt: starred ? new Date().toISOString() : null } : n)),
    );
    try {
      await nodesApi.setStarred(node.id, starred);
    } catch (err) {
      setChildren((prev) => prev.map((n) => (n.id === node.id ? { ...n, starredAt: node.starredAt } : n)));
      showToast(errorMessage(err), 'danger');
    }
  }

  /** Previewable rows in the order they are shown, so the overlay's arrows step through the folder. */
  const previewableRows = useMemo(() => visibleRows.filter(canPreview), [visibleRows, canPreview]);
  const previewIndex = previewableRows.findIndex((n) => n.id === previewNodeId);
  const previewNode = previewIndex >= 0 ? previewableRows[previewIndex] : null;

  /**
   * *These sentences said "permanently" and "there's no trash to recover from" until 2026-07-28, and both
   * had been untrue since the Trash shipped* (DESIGN.md §4.6, ARCHITECTURE.md §3 "Delete"). Delete has moved
   * to the trash for a while now, restorable until its retention window closes — so the dialog was warning
   * about a consequence the product no longer has, which is the kind of copy that teaches a member to
   * distrust every other warning in the app. Corrected here rather than left to disagree with the docs
   * (AGENTS.md §2 #1).
   */
  const deleteCopy = (() => {
    if (!deleteTarget) return null;
    if (deleteTarget.kind === 'bulk') {
      return {
        title: `Delete ${deleteTarget.ids.length} items?`,
        description: 'They move to your trash, where you can restore them. They keep using your allowance until the trash is emptied.',
        confirmLabel: 'Move to trash',
      };
    }
    const node = deleteTarget.node;
    if (node.type === 'folder') {
      const count = deleteDescendantCount;
      return {
        title: `Delete "${node.name}"?`,
        description:
          count === null
            ? 'It moves to your trash, where you can restore it.'
            : count > 0
              ? `This folder and ${count} item${count === 1 ? '' : 's'} inside it move to your trash together, and come back together if you restore them.`
              : 'This folder is empty. It moves to your trash, where you can restore it.',
        confirmLabel: 'Move to trash',
      };
    }
    return {
      title: `Delete "${node.name}"?`,
      description: 'It moves to your trash, where you can restore it. It keeps using your allowance until the trash is emptied.',
      confirmLabel: 'Move to trash',
    };
  })();

  const spaceDeleteCopy = spaceDeleteTarget
    ? spaceDeleteTarget.itemCount > 0
      ? {
          title: `"${spaceDeleteTarget.name}" isn't empty`,
          description: `It still holds ${spaceDeleteTarget.itemCount} item${spaceDeleteTarget.itemCount === 1 ? '' : 's'} (${formatBytes(spaceDeleteTarget.usedBytes)}). Move or delete them first — deleting a space never deletes what's inside it.`,
          confirmLabel: 'Delete space',
        }
      : {
          title: `Delete "${spaceDeleteTarget.name}"?`,
          description:
            'This space is empty, so nothing is lost. Any amount you set aside for it goes back to your overall allowance.',
          confirmLabel: 'Delete space',
        }
    : null;

  const activeUploadCount = uploads.filter(
    (u) => u.status === 'waiting' || u.status === 'uploading' || u.status === 'working' || u.status === 'paused',
  ).length;

  const otherCappedBytes = spaces
    .filter((s) => s.id !== spaceBeingEdited?.id && s.allowanceBytes !== null)
    .reduce((total, s) => total + (s.allowanceBytes ?? 0), 0);

  return (
    <AppShell
      role={user.role}
      displayName={user.displayName}
      email={user.email}
      usedBytes={usedBytes}
      quotaBytes={quotaBytes}
      spaces={{
        spaces,
        activeSpaceId,
        onSelectSpace: handleSelectSpace,
        onCreateSpace: openCreateSpace,
        onEditSpace: openEditSpace,
        onDeleteSpace: setSpaceDeleteTarget,
      }}
      breadcrumbItems={[{ id: null, label: activeSpace?.name ?? 'My files' }, ...breadcrumbItems]}
      onNavigateBreadcrumb={goToFolder}
      onUploadClick={triggerFilePicker}
      activeUploadCount={activeUploadCount}
      hasUnseenFailure={hasUnseenFailure}
      onActivityClick={handleActivityClick}
    >
      <input
        ref={hiddenInputRef}
        type="file"
        multiple
        className="pv-visually-hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) handleFilesSelected(files);
          e.target.value = '';
        }}
      />

      {/* The folder picker (DESIGN.md §4.7). `webkitdirectory` is the attribute every engine ships; React
          needs it spelled in the DOM's own casing, which is why it is not camelCased like the rest. */}
      <input
        ref={hiddenFolderInputRef}
        type="file"
        multiple
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- webkitdirectory has no typed prop
        {...({ webkitdirectory: '', directory: '' } as any)}
        className="pv-visually-hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) void handleFolderSelected(files);
          e.target.value = '';
        }}
      />

      {/* The breadcrumb says where you are inside the space; this says which space, and what it has
          left. It is also the page's only `h1` — the file browser had none at all before the
          2026-07-28 pass, which is a real gap for anyone navigating by heading. */}
      <div className="pv-files__page-header">
        <PageHeader
          title={activeSpace?.name ?? 'My files'}
          description={
            activeSpace?.allowanceBytes != null
              ? `${formatBytes(activeSpace.usedBytes)} of the ${formatBytes(activeSpace.allowanceBytes)} set aside for this space.`
              : `${formatBytes(usedBytes)} of your ${formatBytes(quotaBytes)} allowance used.`
          }
        />
      </div>

      <FileBrowserToolbar
        filterValue={filterValue}
        onFilterChange={setFilterValue}
        onNewFolder={() => setNewFolderOpen(true)}
        onUploadFolder={triggerFolderPicker}
        onSearchEverywhere={() => navigate('/search')}
        sortField={sortField}
        sortDirection={sortDirection}
        onMobileSortChange={(field, direction) => setSortOverride({ field, direction })}
        view={view}
        onViewChange={setViewOverride}
        selectedCount={selectedIds.size}
        onClearSelection={() => setSelectedIds(new Set())}
        onBulkMove={openBulkMove}
        onBulkDelete={openDeleteBulk}
      />

      {loadState === 'loading' && (view === 'grid' ? <FileGridSkeleton /> : <FileTableSkeleton />)}

      {loadState === 'error' && (
        <EmptyState
          tone="error"
          icon={<AlertEmptyIcon />}
          title="Couldn't load this folder"
          description="Something went wrong on our end. Your files are safe — check your connection and try again."
          action={{ label: 'Try again', onClick: handleRetryLoad }}
        />
      )}

      {loadState === 'loaded' && visibleRows.length === 0 && filterValue.trim() !== '' && (
        <EmptyState
          icon={<SearchEmptyIcon />}
          title="No files match your filter"
          description={`Nothing in this folder matches "${filterValue.trim()}". Try a different word, or clear the filter to see everything here.`}
          action={{ label: 'Clear filter', onClick: () => setFilterValue('') }}
        />
      )}

      {loadState === 'loaded' && visibleRows.length === 0 && filterValue.trim() === '' && (
        <div className="pv-files__empty">
          <EmptyState
            icon={<FolderEmptyIcon />}
            title={currentFolderId === null ? `"${activeSpace?.name ?? 'This space'}" is empty` : 'This folder is empty'}
            description="A starting point, not a dead end — drag files in or upload from your device."
          />
          <UploadDropzone onFilesSelected={handleFilesSelected} />
        </div>
      )}

      {/* One layout or the other, chosen by the toolbar and defaulted from the preference (DESIGN.md §4.10).
          The grid carries four actions on the tile and sends the rest to the same bottom sheet the mobile
          layout uses — reusing it rather than inventing a second overflow menu that would drift from it. */}
      {loadState === 'loaded' && visibleRows.length > 0 && view === 'grid' && (
        <FileGrid
          rows={visibleRows}
          selectedIds={selectedIds}
          onToggleSelect={handleToggleSelect}
          onOpenFolder={goToFolder}
          onDownload={handleDownload}
          onPreview={(node) => setPreviewNodeId(node.id)}
          canPreview={canPreview}
          onOpenActions={setMobileActionNode}
        />
      )}

      {loadState === 'loaded' && visibleRows.length > 0 && view === 'table' && (
        <FileTable
          rows={visibleRows}
          sortField={sortField}
          sortDirection={sortDirection}
          onSort={handleHeaderSort}
          selectedIds={selectedIds}
          onToggleSelect={handleToggleSelect}
          onToggleSelectAll={handleToggleSelectAll}
          onOpenFolder={goToFolder}
          onDownload={handleDownload}
          onRename={openRename}
          onMove={openMove}
          onDelete={openDeleteSingle}
          onOpenMobileActions={setMobileActionNode}
          onPreview={(node) => setPreviewNodeId(node.id)}
          canPreview={canPreview}
          onCopy={(node) => void handleCopy(node)}
          onToggleStar={(node) => void handleToggleStar(node)}
          onShowVersions={setVersionsTarget}
        />
      )}

      {isDraggingOverWindow && (
        <div className="pv-files__drag-overlay">
          <UploadDropzone onFilesSelected={handleFilesSelected} />
        </div>
      )}

      <UploadTray
        items={uploads}
        collapsed={trayCollapsed}
        onToggleCollapse={() => setTrayCollapsed((v) => !v)}
        onDismiss={() => {
          setUploads([]);
        }}
        onPause={handlePauseUpload}
        onResume={handleResumeUpload}
        onCancel={handleCancelUpload}
        onRetry={handleRetryUpload}
        onReplace={handleReplaceUpload}
        onKeepBoth={handleKeepBothUpload}
        onPauseAll={handlePauseAll}
        onResumeAll={handleResumeAll}
        onCancelAll={handleCancelAll}
        onRetryAllFailed={handleRetryAllFailed}
      />

      <BottomSheet open={!!mobileActionNode} onClose={() => setMobileActionNode(null)} title={mobileActionNode?.name}>
        <div className="pv-mobile-actions">
          {mobileActionNode?.type === 'file' && canPreview(mobileActionNode) && (
            <button
              type="button"
              className="pv-mobile-actions__item"
              onClick={() => {
                if (mobileActionNode) setPreviewNodeId(mobileActionNode.id);
                setMobileActionNode(null);
              }}
            >
              Preview
            </button>
          )}
          <button
            type="button"
            className="pv-mobile-actions__item"
            onClick={() => {
              if (mobileActionNode) handleDownload(mobileActionNode);
              setMobileActionNode(null);
            }}
          >
            {mobileActionNode?.type === 'folder' ? 'Download as zip' : 'Download'}
          </button>
          <button
            type="button"
            className="pv-mobile-actions__item"
            onClick={() => {
              if (mobileActionNode) void handleToggleStar(mobileActionNode);
              setMobileActionNode(null);
            }}
          >
            {mobileActionNode?.starredAt ? 'Remove star' : 'Star'}
          </button>
          {mobileActionNode?.type === 'file' && mobileActionNode.versionCount > 0 && (
            <button
              type="button"
              className="pv-mobile-actions__item"
              onClick={() => {
                setVersionsTarget(mobileActionNode);
                setMobileActionNode(null);
              }}
            >
              Earlier versions
            </button>
          )}
          <button
            type="button"
            className="pv-mobile-actions__item"
            onClick={() => {
              if (mobileActionNode) void handleCopy(mobileActionNode);
              setMobileActionNode(null);
            }}
          >
            Copy
          </button>
          <button
            type="button"
            className="pv-mobile-actions__item"
            onClick={() => {
              if (mobileActionNode) openRename(mobileActionNode);
              setMobileActionNode(null);
            }}
          >
            Rename
          </button>
          <button
            type="button"
            className="pv-mobile-actions__item"
            onClick={() => {
              if (mobileActionNode) openMove(mobileActionNode);
              setMobileActionNode(null);
            }}
          >
            Move
          </button>
          <button
            type="button"
            className="pv-mobile-actions__item pv-mobile-actions__item--danger"
            onClick={() => {
              if (mobileActionNode) openDeleteSingle(mobileActionNode);
              setMobileActionNode(null);
            }}
          >
            Delete
          </button>
        </div>
      </BottomSheet>

      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteCopy?.title ?? ''}
        description={deleteCopy?.description ?? ''}
        confirmLabel={deleteCopy?.confirmLabel ?? 'Move to trash'}
        loading={dialogSubmitting}
        error={dialogError}
        onConfirm={handleConfirmDelete}
        onCancel={handleCancelDelete}
      />

      <ConfirmDialog
        open={!!spaceDeleteTarget}
        title={spaceDeleteCopy?.title ?? ''}
        description={spaceDeleteCopy?.description ?? ''}
        confirmLabel={spaceDeleteCopy?.confirmLabel ?? 'Delete space'}
        confirmDisabled={(spaceDeleteTarget?.itemCount ?? 0) > 0}
        loading={dialogSubmitting}
        error={dialogError}
        onConfirm={handleConfirmDeleteSpace}
        onCancel={() => {
          if (dialogSubmitting) return;
          setSpaceDeleteTarget(null);
          setDialogError(null);
        }}
      />

      <RenameDialog
        open={!!renameTarget}
        currentName={renameTarget?.name ?? ''}
        siblingNames={renameSiblingNames}
        submitting={dialogSubmitting}
        serverError={dialogError}
        onSubmit={handleRenameSubmit}
        onCancel={handleCancelRename}
      />

      <NewFolderDialog
        open={newFolderOpen}
        siblingNames={newFolderSiblingNames}
        onCreate={handleCreateFolder}
        onCancel={() => setNewFolderOpen(false)}
      />

      <MoveDialog
        open={!!moveTarget}
        itemLabel={moveInfo?.itemLabel ?? ''}
        rootLabel={activeSpace?.name ?? 'My files'}
        nodes={moveFolders}
        currentParentId={moveInfo?.currentParentId ?? null}
        excludedIds={moveExcludedIds}
        submitting={dialogSubmitting}
        serverError={dialogError}
        onSubmit={handleMoveSubmit}
        onCancel={handleCancelMove}
      />

      <SpaceDialog
        open={spaceDialogOpen}
        space={spaceBeingEdited}
        existingNames={spaces.filter((s) => s.id !== spaceBeingEdited?.id).map((s) => s.name)}
        quotaBytes={quotaBytes}
        otherCappedBytes={otherCappedBytes}
        submitting={dialogSubmitting}
        serverError={dialogError}
        onSubmit={handleSpaceSubmit}
        onCancel={() => {
          if (dialogSubmitting) return;
          setSpaceDialogOpen(false);
          setDialogError(null);
        }}
      />

      <VersionsDialog
        open={versionsTarget !== null}
        node={versionsTarget}
        onClose={() => setVersionsTarget(null)}
        onRestored={() => {
          setReloadToken((t) => t + 1);
          showToast('That version is now the current file.');
        }}
      />

      {previewNode && (
        <PreviewOverlay
          node={previewNode}
          previewMaxBytes={user.previewMaxBytes}
          onClose={() => setPreviewNodeId(null)}
          onDownload={handleDownload}
          onStep={(delta) => {
            const next = previewableRows[previewIndex + delta];
            if (next) setPreviewNodeId(next.id);
          }}
          hasPrevious={previewIndex > 0}
          hasNext={previewIndex >= 0 && previewIndex < previewableRows.length - 1}
        />
      )}

      <ActivityPanel
        open={activityPanelOpen}
        onClose={() => setActivityPanelOpen(false)}
        entries={activityEntries}
        onRetry={handleRetryUpload}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
