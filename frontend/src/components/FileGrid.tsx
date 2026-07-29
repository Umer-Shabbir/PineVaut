// The grid layout of a folder (DESIGN.md §4.10, §6.4 "File grid"; Screens.md Screen 5).
//
// **Type icons, never thumbnails, and that is not an omission.** Screens.md Screen 5 says "never show a
// preview or thumbnail of file contents. Type icons only, at every size, in every layout", and the note in
// Screens.md "Before you start" explains why previews were overruled in 2026-07-28 while thumbnails were not:
// a preview decrypts *the one file somebody clicked*, where a thumbnail grid decrypts every file in the folder
// to draw one screen. So a grid here is a different shape for the same information — bigger icon, name, one
// line of detail — and not a picture wall.
//
// It carries the same actions as `FileTable`, on the same rules, because a member who prefers this layout must
// not lose anything by preferring it. What it deliberately does *not* carry is the sort header: a grid has no
// column to click, so sorting stays in the toolbar's select where the mobile layout already put it.
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { SkeletonBlock } from '@/components/Skeleton';
import { StatusPill } from '@/components/StatusPill';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { FileNode } from '@/types/files';
import './FileGrid.css';

interface FileGridProps {
  rows: FileNode[];
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onDownload: (node: FileNode) => void;
  onPreview: (node: FileNode) => void;
  canPreview: (node: FileNode) => boolean;
  /**
   * Everything past the four above goes in the overflow sheet rather than onto the tile.
   *
   * A tile has room for one control, not seven, and the mobile layout already has a sheet carrying exactly
   * this set (`pages/Files.tsx`) — so the grid reuses it rather than inventing a second answer that would
   * drift from the first.
   */
  onOpenActions: (node: FileNode) => void;
}

function MoreIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="3.5" r="1" fill="currentColor" />
      <circle cx="8" cy="8" r="1" fill="currentColor" />
      <circle cx="8" cy="12.5" r="1" fill="currentColor" />
    </svg>
  );
}

function StarIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.6l1.7 3.5 3.8.5-2.8 2.7.7 3.8L8 11.2l-3.4 1.9.7-3.8-2.8-2.7 3.8-.5L8 2.6Z" fill="currentColor" />
    </svg>
  );
}

/** Matches `FileTable`'s badge exactly: a file that isn't stored yet must not look like one that is. */
function StateBadge({ node }: { node: FileNode }) {
  if (node.type !== 'file' || node.state === 'ready') return null;
  return node.state === 'pending' ? (
    <StatusPill tone="info">Saving</StatusPill>
  ) : (
    <StatusPill tone="danger">Didn't finish</StatusPill>
  );
}

export function FileGrid({
  rows,
  selectedIds,
  onToggleSelect,
  onOpenFolder,
  onDownload,
  onPreview,
  canPreview,
  onOpenActions,
}: FileGridProps) {
  return (
    <ul className="pv-file-grid">
      {rows.map((node) => {
        const isFolder = node.type === 'folder';
        const selected = selectedIds.has(node.id);
        return (
          <li
            key={node.id}
            className={`pv-file-grid__item${selected ? ' pv-file-grid__item--selected' : ''}`}
          >
            {/* The tile's own control, which is what a click on the tile does — a folder opens, a file the
                app can render previews, and anything else downloads. Identical to the table's name button
                (DESIGN.md §4.8), because it is the same decision. */}
            <button
              type="button"
              className="pv-file-grid__open"
              onClick={() => {
                if (isFolder) onOpenFolder(node.id);
                else if (canPreview(node)) onPreview(node);
                else onDownload(node);
              }}
            >
              <span className="pv-file-grid__icon">
                <FileTypeIcon node={node} size={28} />
              </span>
              <span className="pv-file-grid__name">{node.name}</span>
              <span className="pv-file-grid__meta">
                {isFolder ? 'Folder' : formatBytes(node.sizeBytes ?? 0)}
                {' · '}
                {formatTimestamp(node.modifiedAt)}
              </span>
            </button>

            <div className="pv-file-grid__badges">
              {/* Two signals, never colour alone (DESIGN.md §6.6) — the filled star carries its own label. */}
              {node.starredAt && (
                <span className="pv-file-grid__star" title="Starred" aria-label="Starred">
                  <StarIcon />
                </span>
              )}
              {node.versionCount > 0 && (
                <span
                  className="pv-file-grid__versions"
                  title={`${node.versionCount} earlier version${node.versionCount === 1 ? '' : 's'}`}
                >
                  v{node.versionCount + 1}
                </span>
              )}
              <StateBadge node={node} />
            </div>

            {/* Selection is a real checkbox rather than a click-to-select tile: the tile is already the
                control that opens the thing, and one target cannot mean both. */}
            <input
              className="pv-file-grid__checkbox"
              type="checkbox"
              aria-label={`Select ${node.name}`}
              checked={selected}
              onChange={() => onToggleSelect(node.id)}
            />

            <button
              type="button"
              className="pv-file-grid__more"
              aria-label={`Actions for ${node.name}`}
              onClick={() => onOpenActions(node)}
            >
              <MoreIcon />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Skeletons matching the tile geometry, never a spinner (DESIGN.md §6.5). */
export function FileGridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <ul className="pv-file-grid pv-file-grid--skeleton">
      {Array.from({ length: count }).map((_, index) => (
        <li key={index} className="pv-file-grid__item">
          <div className="pv-file-grid__open">
            <span className="pv-file-grid__icon">
              <SkeletonBlock width="28px" height="28px" radius="6px" />
            </span>
            <SkeletonBlock width={`${86 - (index % 4) * 8}%`} height="13px" />
            <SkeletonBlock width="60%" height="11px" />
          </div>
        </li>
      ))}
    </ul>
  );
}
