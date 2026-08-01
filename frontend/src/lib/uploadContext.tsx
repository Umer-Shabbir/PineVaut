// The upload tray and the activity panel, lifted out of Files.tsx so an upload survives navigating to
// another page — not only a page reload (DESIGN.md §4.11's original scope). Until this existed, `uploads`
// was `useState` local to Files.tsx, and Files.tsx was the only page that rendered `<UploadTray>` and
// `<ActivityPanel>` — so leaving `/files` for `/search`, `/trash`, or any other route unmounted them,
// and the topbar's activity badge (driven by the same local state, passed down as a prop) went with it.
// The upload itself kept going — tus's `XMLHttpRequest` isn't tied to a component — only the UI's memory
// of it was lost, exactly like the reload bug DESIGN.md §4.11 fixed, one route change short of it.
//
// This module owns the tray-visible lifecycle of an upload: starting a transfer, mirroring it into
// `offlineUploadQueue` so a reload can still find it, polling the job once the server has the bytes, and
// the pause/resume/cancel/retry/replace/keep-both handlers the tray and the activity panel call. It does
// not own drag-and-drop or folder-tree creation — `handleFilesSelected`/`handleFolderSelected` stay in
// Files.tsx, because a drop target and a folder picker only make sense on the file browser itself; they
// call `enqueueUpload`/`enqueueOffline` here to hand a chosen file off to the shared tray.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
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
import { useOnlineStatus } from '@/lib/useOnlineStatus';
import { useToasts } from '@/lib/useToasts';
import * as uploadApi from '@/api/upload';
import * as jobsApi from '@/api/jobs';
import type { UploadHandle } from '@/api/upload';
import type { Job, JobStatus } from '@/api/jobs';
import type { UploadItem, UploadStatus } from '@/types/upload';
import type { ActivityEntry } from '@/types/activity';
import type { ToastItem } from '@/types/toast';

/** The second phase of an upload (Screens.md Screen 6): bytes are in, the server is chunking/replicating. */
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

export interface StartUploadInput {
  id: string;
  name: string;
  file: File;
  spaceId: string;
  parentId: string | null;
}

interface UploadContextValue {
  uploads: UploadItem[];
  trayCollapsed: boolean;
  setTrayCollapsed: (value: boolean | ((prev: boolean) => boolean)) => void;
  activityPanelOpen: boolean;
  activityEntries: ActivityEntry[];
  activeUploadCount: number;
  hasUnseenFailure: boolean;
  toasts: ToastItem[];
  dismissToast: (id: string) => void;
  /** Starts a brand-new transfer for a freshly chosen file (Files.tsx's drag-drop / picker paths). */
  enqueueUpload: (input: StartUploadInput, onConflict?: uploadApi.UploadConflictPolicy) => void;
  /** Same, but held in this browser until a connection comes back (Architecture.md §2 "queues uploads"). */
  enqueueOfflineUpload: (input: StartUploadInput) => Promise<void>;
  dismissTray: () => void;
  openActivityPanel: () => void;
  closeActivityPanel: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onReplace: (id: string) => void;
  onKeepBoth: (id: string) => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onCancelAll: () => void;
  onRetryAllFailed: () => void;
  /** A finished or failed job means the space/quota figures a caller is showing may be stale. */
  onSettled: (callback: () => void) => () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

export function useUploadContext(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUploadContext must be used within UploadProvider');
  return ctx;
}

interface UploadProviderProps {
  userId: string;
  notifyUploadFinished: 'toast' | 'quiet';
  notifyUploadFailed: 'toast' | 'quiet';
  children: ReactNode;
}

/**
 * Scoped to `userId` throughout, for the reason `offlineUploadQueue.ts` gives: a shared browser can hold
 * entries belonging to whoever was signed in before, and this component only exists inside `RequireAuth`
 * (App.tsx), so a sign-out/sign-in remounts it with a fresh `userId` rather than needing to reset anything
 * by hand.
 */
export function UploadProvider({ userId, notifyUploadFinished, notifyUploadFailed, children }: UploadProviderProps) {
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [trayCollapsed, setTrayCollapsed] = useState(false);
  const [activityPanelOpen, setActivityPanelOpen] = useState(false);
  const [seenFailureIds, setSeenFailureIds] = useState<Set<string>>(new Set());
  const { toasts, showToast, dismissToast } = useToasts();
  const online = useOnlineStatus();

  const filesByUploadIdRef = useRef<Map<string, File>>(new Map());
  const handlesByUploadIdRef = useRef<Map<string, UploadHandle>>(new Map());
  const jobIdByUploadIdRef = useRef<Map<string, string>>(new Map());
  const spaceByUploadIdRef = useRef<Map<string, string>>(new Map());
  const parentByUploadIdRef = useRef<Map<string, string | null>>(new Map());
  /** Callbacks a page registers to hear "a job just finished or failed" — its space/quota figures may be stale. */
  const settledListenersRef = useRef<Set<() => void>>(new Set());

  const onSettled = useCallback((callback: () => void) => {
    settledListenersRef.current.add(callback);
    return () => {
      settledListenersRef.current.delete(callback);
    };
  }, []);

  const notifySettled = useCallback(() => {
    settledListenersRef.current.forEach((cb) => cb());
  }, []);

  function patchUpload(uploadId: string, changes: Partial<UploadItem>) {
    setUploads((prev) =>
      prev.map((u) => (u.id === uploadId ? { ...u, ...changes, updatedAt: new Date().toISOString() } : u)),
    );
  }

  /** Writes one unfinished upload into this browser's holding area, so a reload can pick it up again. */
  const holdUpload = useCallback(
    (item: StartUploadInput, onConflict: uploadApi.UploadConflictPolicy) => {
      if (!offlineQueueAvailable()) return;
      void enqueueOffline(indexedDbUploadStore, {
        id: item.id,
        file: item.file,
        name: item.name,
        spaceId: item.spaceId,
        parentId: item.parentId,
        ownerUserId: userId,
        queuedAt: Date.now(),
        phase: 'sending',
        onConflict,
      }).catch(() => {});
    },
    [userId],
  );

  /** Starts one transfer and settles when the server has taken the bytes (or refused them). */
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
            void releaseBytes(indexedDbUploadStore, uploadId, accepted?.jobId).catch(() => {});
            filesByUploadIdRef.current.delete(uploadId);
            patchUpload(uploadId, { status: 'working', progress: 100, retryable: false });
            notifySettled();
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
            } else if (refusal.code === 'UPLOAD_TOO_LARGE') {
              patchUpload(uploadId, {
                status: 'too-large',
                sizeBytes: refusal.sizeBytes ?? file.size,
                limitBytes: refusal.limitBytes ?? 0,
                errorMessage: refusal.message,
              });
            } else if (refusal.code === 'NAME_TAKEN') {
              patchUpload(uploadId, {
                status: 'name-taken',
                existingIsFile: refusal.existingIsFile ?? true,
                errorMessage: refusal.message,
              });
            } else {
              patchUpload(uploadId, { status: 'failed', errorMessage: refusal.message });
            }
            if (
              refusal.code === 'QUOTA_EXCEEDED' ||
              refusal.code === 'NAME_TAKEN' ||
              refusal.code === 'UPLOAD_TOO_LARGE'
            ) {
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
    [notifySettled],
  );

  const enqueueUpload = useCallback(
    (input: StartUploadInput, onConflict: uploadApi.UploadConflictPolicy = 'reject') => {
      const { id, name, file, spaceId, parentId } = input;
      filesByUploadIdRef.current.set(id, file);
      spaceByUploadIdRef.current.set(id, spaceId);
      parentByUploadIdRef.current.set(id, parentId);
      setTrayCollapsed(false);
      setUploads((prev) => [
        ...prev,
        { id, name, sizeBytes: file.size, status: 'uploading', progress: 0, updatedAt: new Date().toISOString() },
      ]);
      holdUpload({ id, name, file, spaceId, parentId }, onConflict);
      void startTransfer(id, file, spaceId, parentId, onConflict).catch(() => {});
    },
    [holdUpload, startTransfer],
  );

  const enqueueOfflineUpload = useCallback(
    async (input: StartUploadInput) => {
      const { id, name, file, spaceId, parentId } = input;
      setTrayCollapsed(false);
      setUploads((prev) => [
        ...prev,
        { id, name, sizeBytes: file.size, status: 'queued', progress: 0, updatedAt: new Date().toISOString() },
      ]);
      try {
        await enqueueOffline(indexedDbUploadStore, {
          id,
          file,
          name,
          spaceId,
          parentId,
          ownerUserId: userId,
          queuedAt: Date.now(),
        });
      } catch {
        patchUpload(id, {
          status: 'failed',
          errorMessage: "This file couldn't be held for later. Try again once you're back online.",
        });
      }
    },
    [userId],
  );

  // Follows the server-side phase of every upload that has been handed over (Screens.md Screen 6's
  // "working" state). Polling, not a socket: the backend is one process that can idle-sleep on a free
  // tier (ARCHITECTURE.md §9), and a poll survives that where a held connection wouldn't.
  useEffect(() => {
    const isTracking = uploads.some((u) => u.status === 'waiting' || u.status === 'working');
    if (!isTracking) return;
    const interval = window.setInterval(() => {
      jobsApi
        .listJobs()
        .then((jobs: Job[]) => {
          let anyFinished = false;
          const announce: { text: string; danger: boolean }[] = [];
          // Jobs already claimed by a tracked upload, so the name-based fallback below never double-matches
          // one job to two rows.
          const claimedJobIds = new Set(jobIdByUploadIdRef.current.values());
          setUploads((prev) => {
            let changed = false;
            const next = prev.map((u) => {
              let jobId = jobIdByUploadIdRef.current.get(u.id);
              // A resumed transfer that had already fully arrived settles with no response body (tus
              // settles on the `HEAD` that discovered the offset, not the `PATCH` that would have carried
              // one — src/api/upload.ts's `onAccepted(null)` case), so this upload was never given a jobId
              // to follow and would otherwise sit at "working" forever, invisible to every poll after this
              // one. It is still the same file with the same name in the same tray, and the tray already
              // scopes `/api/jobs` to this member, so matching by name against whichever of their own
              // upload jobs isn't already spoken for recovers the row rather than losing it silently.
              if (!jobId && u.status === 'working') {
                const match = jobs.find(
                  (j) => j.type === 'upload' && j.nodeName === u.name && !claimedJobIds.has(j.id),
                );
                if (match) {
                  jobId = match.id;
                  jobIdByUploadIdRef.current.set(u.id, jobId);
                  claimedJobIds.add(jobId);
                  // Written back so a later reload's restore (which reads `entry.jobId` straight off the
                  // stored row) finds it too, instead of repeating this same recovery from scratch.
                  void markHeld(indexedDbUploadStore, u.id, { jobId }).catch(() => {});
                }
              }
              const job = jobId ? jobs.find((j) => j.id === jobId) : undefined;
              if (!job) return u;
              const status = jobStatusToUploadStatus(job.status);
              if (status === u.status) return u;
              changed = true;
              if (status === 'finished' || status === 'failed') anyFinished = true;
              if (status === 'finished') {
                void forgetOffline(indexedDbUploadStore, u.id).catch(() => {});
              } else if (status === 'failed') {
                void markHeld(indexedDbUploadStore, u.id, {
                  phase: 'failed',
                  errorMessage: job.error ?? undefined,
                }).catch(() => {});
              }
              if (status === 'finished' && notifyUploadFinished === 'toast') {
                announce.push({ text: `"${u.name}" is safely stored.`, danger: false });
              }
              if (status === 'failed' && notifyUploadFailed === 'toast') {
                announce.push({
                  text: `"${u.name}" didn't finish, and nothing was stored. The tray says why.`,
                  danger: true,
                });
              }
              return { ...u, status, errorMessage: job.error ?? undefined, updatedAt: job.updatedAt };
            });
            return changed ? next : prev;
          });
          for (const item of announce) showToast(item.text, item.danger ? 'danger' : 'success');
          if (anyFinished) notifySettled();
        })
        .catch(() => {
          // Best-effort polling only.
        });
    }, 4000);
    return () => window.clearInterval(interval);
  }, [uploads, showToast, notifyUploadFinished, notifyUploadFailed, notifySettled]);

  /**
   * Puts back the uploads a reload (or, now, a route change) interrupted (DESIGN.md §4.11,
   * `lib/offlineUploadQueue.ts`). Runs once per member — the ref, not the dependency list, guarantees
   * that, because `startTransfer` is a new identity across renders.
   *
   * **The ref is only claimed once the restore genuinely completes, not when it starts.** It used to be
   * claimed up front, which is wrong under React 18 StrictMode (and any other double-invoke of an effect):
   * the first mount's cleanup sets `cancelled = true` before `restore()` gets anywhere, and the second,
   * real mount then saw the ref already claimed and skipped restoring entirely — silently, because
   * `uploads` simply stayed empty and the tray had nothing to show. Claiming it only on an uncancelled
   * completion means a cancelled attempt leaves the ref clear, so the next real mount tries again.
   */
  const restoredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!offlineQueueAvailable() || restoredRef.current === userId) return;
    let cancelled = false;

    async function restore() {
      const held = await heldFor(indexedDbUploadStore, userId).catch(() => []);
      if (cancelled) return;
      restoredRef.current = userId;
      const interrupted = held.filter((entry) => entry.phase !== 'offline');
      if (interrupted.length === 0) return;

      setUploads((prev) => {
        const known = new Set(prev.map((u) => u.id));
        const rows: UploadItem[] = interrupted
          .filter((entry) => !known.has(entry.id))
          .map((entry) => ({
            id: entry.id,
            name: entry.name,
            sizeBytes: entry.sizeBytes,
            status: entry.phase === 'failed' ? 'failed' : entry.phase === 'sending' ? 'uploading' : 'working',
            progress: entry.phase === 'handed-over' ? 100 : 0,
            errorMessage: entry.errorMessage,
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
  }, [startTransfer, userId]);

  /** Sends whatever this member has queued while offline, and reports what became of it. */
  useEffect(() => {
    if (!online || !offlineQueueAvailable()) return;
    let cancelled = false;

    async function drainQueue() {
      const pending = await queuedFor(indexedDbUploadStore, userId).catch(() => []);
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

      const report = await drainOffline(indexedDbUploadStore, userId, async (entry) => {
        filesByUploadIdRef.current.set(entry.id, entry.file);
        spaceByUploadIdRef.current.set(entry.id, entry.spaceId);
        parentByUploadIdRef.current.set(entry.id, entry.parentId);
        patchUpload(entry.id, { status: 'uploading', progress: 0 });
        await startTransfer(entry.id, entry.file, entry.spaceId, entry.parentId);
      });

      if (cancelled) return;
      for (const outcome of report.outcomes) {
        if (outcome.result === 'abandoned') {
          patchUpload(outcome.id, { status: 'failed', errorMessage: outcome.message });
        }
      }
    }

    void drainQueue().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [online, startTransfer, userId]);

  function handlePauseUpload(id: string) {
    handlesByUploadIdRef.current.get(id)?.pause();
    patchUpload(id, { status: 'paused' });
  }

  function handleResumeUpload(id: string) {
    handlesByUploadIdRef.current.get(id)?.resume();
    patchUpload(id, { status: 'uploading' });
  }

  function handleCancelUpload(id: string) {
    void handlesByUploadIdRef.current.get(id)?.cancel().catch(() => {});
    handlesByUploadIdRef.current.delete(id);
    filesByUploadIdRef.current.delete(id);
    jobIdByUploadIdRef.current.delete(id);
    spaceByUploadIdRef.current.delete(id);
    parentByUploadIdRef.current.delete(id);
    void forgetOffline(indexedDbUploadStore, id).catch(() => {});
    setUploads((prev) => prev.filter((u) => u.id !== id));
    notifySettled();
  }

  function resend(id: string, onConflict: uploadApi.UploadConflictPolicy) {
    const file = filesByUploadIdRef.current.get(id);
    const spaceId = spaceByUploadIdRef.current.get(id);
    if (!file || !spaceId) return;
    const parentId = parentByUploadIdRef.current.get(id) ?? null;
    const name = uploads.find((u) => u.id === id)?.name ?? file.name;
    patchUpload(id, {
      status: 'uploading',
      progress: 0,
      errorMessage: undefined,
      existingIsFile: undefined,
      retryable: true,
    });
    holdUpload({ id, name, file, spaceId, parentId }, onConflict);
    void startTransfer(id, file, spaceId, parentId, onConflict).catch(() => {});
  }

  function handleRetryUpload(id: string) {
    resend(id, 'reject');
  }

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

  function handleReplaceUpload(id: string) {
    resend(id, 'replace');
  }

  function handleKeepBothUpload(id: string) {
    resend(id, 'keepBoth');
  }

  function dismissTray() {
    setUploads([]);
  }

  function openActivityPanel() {
    setActivityPanelOpen(true);
    setSeenFailureIds((prev) => {
      const next = new Set(prev);
      uploads.forEach((u) => {
        if (u.status === 'failed') next.add(u.id);
      });
      return next;
    });
  }

  function closeActivityPanel() {
    setActivityPanelOpen(false);
  }

  const activityEntries = useMemo<ActivityEntry[]>(() => {
    return uploads
      .filter((u) => u.status !== 'refused' && u.status !== 'too-large')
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

  const activeUploadCount = uploads.filter(
    (u) => u.status === 'waiting' || u.status === 'uploading' || u.status === 'working' || u.status === 'paused',
  ).length;

  const hasUnseenFailure = uploads.some((u) => u.status === 'failed' && !seenFailureIds.has(u.id));

  const value: UploadContextValue = {
    uploads,
    trayCollapsed,
    setTrayCollapsed,
    activityPanelOpen,
    activityEntries,
    activeUploadCount,
    hasUnseenFailure,
    toasts,
    dismissToast,
    enqueueUpload,
    enqueueOfflineUpload,
    dismissTray,
    openActivityPanel,
    closeActivityPanel,
    onPause: handlePauseUpload,
    onResume: handleResumeUpload,
    onCancel: handleCancelUpload,
    onRetry: handleRetryUpload,
    onReplace: handleReplaceUpload,
    onKeepBoth: handleKeepBothUpload,
    onPauseAll: handlePauseAll,
    onResumeAll: handleResumeAll,
    onCancelAll: handleCancelAll,
    onRetryAllFailed: handleRetryAllFailed,
    onSettled,
  };

  return <UploadContext.Provider value={value}>{children}</UploadContext.Provider>;
}
