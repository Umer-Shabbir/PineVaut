import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { FileBrowserToolbar } from '@/components/FileBrowserToolbar';
import { FileTable, FileTableSkeleton } from '@/components/FileTable';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { UploadDropzone } from '@/components/UploadDropzone';
import { UploadTray } from '@/components/UploadTray';
import { BottomSheet } from '@/components/BottomSheet';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { RenameDialog } from '@/components/RenameDialog';
import { NewFolderDialog } from '@/components/NewFolderDialog';
import { MoveDialog } from '@/components/MoveDialog';
import { SpaceDialog } from '@/components/SpaceDialog';
import { ToastStack } from '@/components/Toast';
import { ActivityPanel } from '@/components/ActivityPanel';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { useOnlineStatus } from '@/lib/useOnlineStatus';
import { indexedDbUploadStore, offlineQueueAvailable } from '@/lib/indexedDbUploadStore';
import {
  drain as drainOffline,
  enqueue as enqueueOffline,
  forget as forgetOffline,
  queuedFor,
} from '@/lib/offlineUploadQueue';
import { errorMessage } from '@/lib/errorMessage';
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

  const [spaces, setSpaces] = useState<Space[]>([]);
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [children, setChildren] = useState<FileNode[]>([]);
  const [breadcrumbItems, setBreadcrumbItems] = useState<BreadcrumbItem[]>([]);
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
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
  // settle on one without an intermediate "pick a space" state.
  useEffect(() => {
    let cancelled = false;
    async function loadSpaces() {
      try {
        const list = await refreshSpaces();
        if (cancelled) return;
        setActiveSpaceId((current) => current ?? list[0]?.id ?? null);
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
              return { ...u, status, errorMessage: job.error ?? undefined, updatedAt: job.updatedAt };
            });
            // Returning `prev` unchanged keeps this effect (and its interval) from restarting on
            // every poll, which a fresh array reference would otherwise trigger.
            return changed ? next : prev;
          });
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
  }, [uploads, refreshSpaces]);

  function patchUpload(uploadId: string, changes: Partial<UploadItem>) {
    setUploads((prev) =>
      prev.map((u) => (u.id === uploadId ? { ...u, ...changes, updatedAt: new Date().toISOString() } : u)),
    );
  }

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
   */
  const startTransfer = useCallback(
    (
      uploadId: string,
      file: File,
      spaceId: string,
      parentId: string | null,
      onConflict: uploadApi.UploadConflictPolicy = 'reject',
    ): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        const handle = uploadApi.startUpload({
          file,
          spaceId,
          parentId,
          onConflict,
          onProgress: (sent, total) => {
            setUploads((prev) =>
              prev.map((u) =>
                u.id === uploadId && u.status === 'uploading'
                  ? { ...u, progress: total > 0 ? Math.round((sent / total) * 100) : 0 }
                  : u,
              ),
            );
          },
          onAccepted: ({ jobId }) => {
            jobIdByUploadIdRef.current.set(uploadId, jobId);
            // Bytes are in; the server takes over from here. The phase changes, the bar goes
            // indeterminate, and the folder gains a `pending` row.
            patchUpload(uploadId, { status: 'working', progress: 100 });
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

        // The tray already reports the outcome via onFailed; this catch only stops the rejection from
        // floating (AGENTS.md §7).
        void startTransfer(id, file, activeSpaceId, currentFolderId).catch(() => {});
      });
    },
    [activeSpaceId, currentFolderId, online, startTransfer, user.id],
  );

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
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) handleFilesSelected(files);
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
  }, [handleFilesSelected]);

  function handlePauseUpload(id: string) {
    handlesByUploadIdRef.current.get(id)?.pause();
    patchUpload(id, { status: 'paused' });
  }

  function handleResumeUpload(id: string) {
    handlesByUploadIdRef.current.get(id)?.resume();
    patchUpload(id, { status: 'uploading' });
  }

  function handleCancelUpload(id: string) {
    // Terminating tells the server to release the allowance it reserved, so a cancelled upload
    // doesn't keep charging the member for bytes that never arrived.
    void handlesByUploadIdRef.current.get(id)?.cancel().catch(() => {});
    handlesByUploadIdRef.current.delete(id);
    filesByUploadIdRef.current.delete(id);
    jobIdByUploadIdRef.current.delete(id);
    spaceByUploadIdRef.current.delete(id);
    parentByUploadIdRef.current.delete(id);
    // Also drop it from the offline queue, or cancelling a file that was waiting for a connection would
    // only remove the row and the file would still go up on the next reconnect.
    void forgetOffline(indexedDbUploadStore, id).catch(() => {});
    setUploads((prev) => prev.filter((u) => u.id !== id));
    void refreshSpaces().catch(() => {});
  }

  function resend(id: string, onConflict: uploadApi.UploadConflictPolicy) {
    const file = filesByUploadIdRef.current.get(id);
    const spaceId = spaceByUploadIdRef.current.get(id) ?? activeSpaceId;
    if (!file || !spaceId) return;
    const parentId = parentByUploadIdRef.current.get(id) ?? currentFolderId;
    patchUpload(id, {
      status: 'uploading',
      progress: 0,
      errorMessage: undefined,
      existingIsFile: undefined,
    });
    void startTransfer(id, file, spaceId, parentId, onConflict).catch(() => {});
  }

  function handleRetryUpload(id: string) {
    resend(id, 'reject');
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

  function triggerFilePicker() {
    hiddenInputRef.current?.click();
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
            return { id: u.id, fileName: u.name, phase: 'failed', statusLabel: 'Failed', errorMessage: u.errorMessage, updatedAt };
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
    setActiveSpaceId(spaceId);
    goToFolder(null);
  }

  function handleHeaderSort(field: SortField) {
    if (field === sortField) {
      setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection(defaultDirectionFor(field));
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

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      if (deleteTarget.kind === 'single') {
        await nodesApi.deleteNode(deleteTarget.node.id);
      } else {
        await nodesApi.bulkDelete(deleteTarget.ids);
      }
      const label =
        deleteTarget.kind === 'bulk' ? `Deleted ${deleteTarget.ids.length} items` : `Deleted "${deleteTarget.node.name}"`;
      setSelectedIds(new Set());
      setDialogSubmitting(false);
      setDeleteTarget(null);
      setReloadToken((t) => t + 1);
      await refreshSpaces().catch(() => []);
      showToast(label);
    } catch (err) {
      setDialogSubmitting(false);
      setDialogError(errorMessage(err));
    }
  }

  function handleCancelDelete() {
    if (dialogSubmitting) return;
    setDeleteTarget(null);
    setDialogError(null);
  }

  function openDeleteSingle(node: FileNode) {
    setRenameTarget(null);
    setMoveTarget(null);
    setDialogError(null);
    setDeleteDescendantCount(null);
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
    setDeleteTarget({ kind: 'bulk', ids: Array.from(selectedIds) });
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
      const remaining = await refreshSpaces();
      if (spaceDeleteTarget.id === activeSpaceId) {
        setActiveSpaceId(remaining[0]?.id ?? null);
        goToFolder(null);
      }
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

  function handleDownload(node: FileNode) {
    const unavailable = downloadApi.downloadUnavailableReason(node);
    if (unavailable) {
      showToast(unavailable, 'danger');
      return;
    }
    downloadApi.downloadNode(node.id);
  }

  const deleteCopy = (() => {
    if (!deleteTarget) return null;
    if (deleteTarget.kind === 'bulk') {
      return {
        title: `Delete ${deleteTarget.ids.length} items?`,
        description: "This deletes them permanently. There's no trash to recover from.",
        confirmLabel: 'Delete permanently',
      };
    }
    const node = deleteTarget.node;
    if (node.type === 'folder') {
      const count = deleteDescendantCount;
      return {
        title: `Delete "${node.name}"?`,
        description:
          count === null
            ? "This can't be undone."
            : count > 0
              ? `This folder and ${count} item${count === 1 ? '' : 's'} inside it will be removed permanently. This can't be undone.`
              : "This folder is empty. Deleting it can't be undone.",
        confirmLabel: 'Delete permanently',
      };
    }
    return {
      title: `Delete "${node.name}"?`,
      description: "This can't be undone — there's no trash to recover it from.",
      confirmLabel: 'Delete permanently',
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
        sortField={sortField}
        sortDirection={sortDirection}
        onMobileSortChange={(field, direction) => {
          setSortField(field);
          setSortDirection(direction);
        }}
        selectedCount={selectedIds.size}
        onClearSelection={() => setSelectedIds(new Set())}
        onBulkMove={openBulkMove}
        onBulkDelete={openDeleteBulk}
      />

      {loadState === 'loading' && <FileTableSkeleton />}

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

      {loadState === 'loaded' && visibleRows.length > 0 && (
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
      />

      <BottomSheet open={!!mobileActionNode} onClose={() => setMobileActionNode(null)} title={mobileActionNode?.name}>
        <div className="pv-mobile-actions">
          {mobileActionNode?.type === 'file' && (
            <button
              type="button"
              className="pv-mobile-actions__item"
              onClick={() => {
                if (mobileActionNode) handleDownload(mobileActionNode);
                setMobileActionNode(null);
              }}
            >
              Download
            </button>
          )}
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
        confirmLabel={deleteCopy?.confirmLabel ?? 'Delete permanently'}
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
