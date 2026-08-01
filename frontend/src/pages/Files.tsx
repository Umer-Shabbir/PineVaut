import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { FileBrowserToolbar } from '@/components/FileBrowserToolbar';
import { FileTable, FileTableSkeleton } from '@/components/FileTable';
import { FileGrid, FileGridSkeleton } from '@/components/FileGrid';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { UploadDropzone } from '@/components/UploadDropzone';
import { BottomSheet } from '@/components/BottomSheet';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { RenameDialog } from '@/components/RenameDialog';
import { NewFolderDialog } from '@/components/NewFolderDialog';
import { MoveDialog } from '@/components/MoveDialog';
import { PreviewOverlay } from '@/components/PreviewOverlay';
import { SpaceDialog } from '@/components/SpaceDialog';
import { VersionsDialog } from '@/components/VersionsDialog';
import { ToastStack } from '@/components/Toast';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { usePreferences } from '@/lib/preferences';
import { useOnlineStatus } from '@/lib/useOnlineStatus';
import { offlineQueueAvailable } from '@/lib/indexedDbUploadStore';
import { useUploadContext } from '@/lib/uploadContext';
import { errorMessage } from '@/lib/errorMessage';
import { readDroppedContents } from '@/lib/dropEntries';
import { defaultDirectionFor, sortNodes } from '@/lib/sortNodes';
import { formatBytes } from '@/lib/format';
import * as nodesApi from '@/api/nodes';
import * as spacesApi from '@/api/spaces';
import * as downloadApi from '@/api/download';
import type { BreadcrumbItem, FileNode, SortDirection, SortField } from '@/types/files';
import type { Space } from '@/types/spaces';
import type { ViewPreference } from '@/types/preferences';
import './Files.css';

type LoadState = 'loading' | 'loaded' | 'error';
type ActionTarget = { kind: 'single'; node: FileNode } | { kind: 'bulk'; ids: string[] } | null;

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

  const [isDraggingOverWindow, setIsDraggingOverWindow] = useState(false);

  const { toasts, showToast, dismissToast } = useToasts();
  /**
   * The tray, the activity panel, and their own upload lifecycle now live above every routed page
   * (`lib/uploadContext.tsx`, `App.tsx`) so they survive leaving `/files` for another route — not only a
   * page reload (DESIGN.md §4.11). This page keeps only what is genuinely its own: the drag-and-drop
   * target and the folder-tree creation below, both of which hand a chosen file to `enqueueUpload`.
   */
  const upload = useUploadContext();

  const hiddenInputRef = useRef<HTMLInputElement>(null);
  /**
   * A second hidden input carrying `webkitdirectory`, because that attribute cannot be toggled usefully on
   * one: a browser decides which picker to show when the input is clicked, and flipping the attribute
   * beforehand is unreliable across browsers. Two inputs, one intent each.
   */
  const hiddenFolderInputRef = useRef<HTMLInputElement>(null);

  const online = useOnlineStatus();

  const quotaBytes = user.quotaBytes;
  /**
   * An admin has made this member read-only (Design.md §4.12), **or** the whole household is in
   * maintenance mode (`settings.maintenanceMode`, ARCHITECTURE.md §5) — either one is enough on its own.
   * Uploading, copying and deleting are refused by the server either way; what this decides is only what
   * the page *offers*, and the answer is that the upload surfaces go rather than being disabled — a
   * greyed-out primary action invites a member to work out what they did wrong, where its absence plus
   * the notice above (the AppShell banner, for maintenance mode) states the thing that is true.
   *
   * Deliberately narrow: it hides uploading and nothing else. Renaming, moving, starring and organising all
   * still work, which is where the line falls, so hiding more would misrepresent it.
   */
  const canUpload = !user.readOnly && !user.maintenanceMode;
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

  /**
   * The upload/quota figures on this page can go stale the moment a job the tray is following finishes or
   * fails — the folder listing gains a `ready` row, or a reservation is released. `useUploadContext`'s
   * `onSettled` is what tells this page to re-fetch rather than this page owning the job-polling itself,
   * because the polling now runs above every page (`lib/uploadContext.tsx`) and has to keep working on
   * routes that show no space/quota figures at all.
   */
  useEffect(
    () =>
      upload.onSettled(() => {
        setReloadToken((t) => t + 1);
        void refreshSpaces().catch(() => {});
      }),
    [upload, refreshSpaces],
  );

  /**
   * The near-allowance note (DESIGN.md §4.10) is switched off: storage reads as unlimited throughout the
   * member-facing UI (cosmetic only — the server-side allowance and its enforcement are unchanged), so a
   * warning about approaching it would contradict everything else on this screen.
   */

  const handleFilesSelected = useCallback(
    (files: File[]) => {
      if (!activeSpaceId) return;
      files.forEach((file) => {
        const id = crypto.randomUUID();
        // Offline, the file is kept in this browser and sent when the connection comes back
        // (Architecture.md §2 "queues uploads"). If this browser can't hold it, the honest answer is to
        // refuse now rather than to promise an upload that would be lost on the next reload.
        if (!online && offlineQueueAvailable()) {
          void upload.enqueueOfflineUpload({ id, name: file.name, file, spaceId: activeSpaceId, parentId: currentFolderId });
          return;
        }
        upload.enqueueUpload({ id, name: file.name, file, spaceId: activeSpaceId, parentId: currentFolderId });
      });
    },
    [activeSpaceId, currentFolderId, online, upload],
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
          upload.enqueueUpload({ id, name, file, spaceId: activeSpaceId, parentId });
        }
      }

      setReloadToken((t) => t + 1);
    },
    [activeSpaceId, currentFolderId, showToast, upload],
  );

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
        description: 'They move to your trash, where you can restore them.',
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
      description: 'It moves to your trash, where you can restore it.',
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
          description: 'This space is empty, so nothing is lost.',
          confirmLabel: 'Delete space',
        }
    : null;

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
      softQuotaBytes={user.softQuotaBytes}
      memberNearQuotaPercent={user.memberNearQuotaPercent}
      breadcrumbItems={[{ id: null, label: activeSpace?.name ?? 'My files' }, ...breadcrumbItems]}
      onNavigateBreadcrumb={goToFolder}
      onUploadClick={triggerFilePicker}
      canUpload={canUpload}
      maintenanceMode={user.maintenanceMode}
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
          description={`${formatBytes(usedBytes)} used.`}
        />
      </div>

      <FileBrowserToolbar
        filterValue={filterValue}
        onFilterChange={setFilterValue}
        onNewFolder={() => setNewFolderOpen(true)}
        onUploadFolder={triggerFolderPicker}
        canUpload={canUpload}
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
            description={
              canUpload
                ? 'A starting point, not a dead end — drag files in or upload from your device.'
                : 'Nothing here yet. This account is read-only, so files have to be added by somebody else.'
            }
          />
          {canUpload && <UploadDropzone onFilesSelected={handleFilesSelected} />}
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

      {/* Not offered to a read-only member: a drop target that accepted the drag and then refused every file
          would be the worst version of this — the whole point of turning them away early is that nothing is
          half-started. The window listener still runs; it just has nothing to show. */}
      {isDraggingOverWindow && canUpload && (
        <div className="pv-files__drag-overlay">
          <UploadDropzone onFilesSelected={handleFilesSelected} />
        </div>
      )}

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

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
