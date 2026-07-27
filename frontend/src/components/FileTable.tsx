import { SkeletonBlock } from '@/components/Skeleton';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { StatusPill } from '@/components/StatusPill';
import { formatBytes, formatDate } from '@/lib/format';
import type { FileNode, SortDirection, SortField } from '@/types/files';
import './FileTable.css';

/**
 * A file that isn't stored yet, or never made it, must not look identical to one that is — the
 * second phase of an upload is invisible otherwise (Screens.md Screen 6 makes the same point about
 * the tray). `ready` is the ordinary case and says nothing.
 */
function StateBadge({ node }: { node: FileNode }) {
  if (node.type !== 'file' || node.state === 'ready') return null;
  return node.state === 'pending' ? (
    <StatusPill tone="info">Saving</StatusPill>
  ) : (
    <StatusPill tone="danger">Didn't finish</StatusPill>
  );
}

interface FileTableProps {
  rows: FileNode[];
  sortField: SortField;
  sortDirection: SortDirection;
  onSort: (field: SortField) => void;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onOpenFolder: (id: string) => void;
  onDownload: (node: FileNode) => void;
  onRename: (node: FileNode) => void;
  onMove: (node: FileNode) => void;
  onDelete: (node: FileNode) => void;
  onOpenMobileActions: (node: FileNode) => void;
}

function SortIcon({ direction }: { direction: SortDirection }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true" className="pv-file-table__sort-icon">
      {direction === 'asc' ? (
        <path d="M2 6.5L5 3.5L8 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

const ACTION_ICONS = {
  download: (
    <path d="M8 2.5v7m0 0L5.3 6.8M8 9.5l2.7-2.7M3 11.5v1.6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-1.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  ),
  rename: (
    <path d="M10.4 2.9l2.7 2.7L5.6 13.1l-3.1.5.5-3.1 7.4-7.6Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  ),
  move: (
    <path d="M3 5.5h6.5l-2-2M13 10.5h-6.5l2 2M3 10.5V5.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  ),
  delete: (
    <path d="M3.5 4.5h9m-7.3 0v-1a1 1 0 0 1 1-1h2.6a1 1 0 0 1 1 1v1m1.7 0-.6 8a1 1 0 0 1-1 .9H5.1a1 1 0 0 1-1-.9l-.6-8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  ),
  more: (
    <>
      <circle cx="8" cy="3.5" r="1" fill="currentColor" />
      <circle cx="8" cy="8" r="1" fill="currentColor" />
      <circle cx="8" cy="12.5" r="1" fill="currentColor" />
    </>
  ),
};

function RowActions({
  node,
  onDownload,
  onRename,
  onMove,
  onDelete,
}: {
  node: FileNode;
  onDownload: (node: FileNode) => void;
  onRename: (node: FileNode) => void;
  onMove: (node: FileNode) => void;
  onDelete: (node: FileNode) => void;
}) {
  return (
    <div className="pv-file-table__actions">
      {node.type === 'file' && (
        <button
          type="button"
          className="pv-file-table__action"
          aria-label={`Download ${node.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onDownload(node);
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            {ACTION_ICONS.download}
          </svg>
        </button>
      )}
      <button
        type="button"
        className="pv-file-table__action"
        aria-label={`Rename ${node.name}`}
        onClick={(e) => {
          e.stopPropagation();
          onRename(node);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          {ACTION_ICONS.rename}
        </svg>
      </button>
      <button
        type="button"
        className="pv-file-table__action"
        aria-label={`Move ${node.name}`}
        onClick={(e) => {
          e.stopPropagation();
          onMove(node);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          {ACTION_ICONS.move}
        </svg>
      </button>
      <button
        type="button"
        className="pv-file-table__action pv-file-table__action--danger"
        aria-label={`Delete ${node.name}`}
        onClick={(e) => {
          e.stopPropagation();
          onDelete(node);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          {ACTION_ICONS.delete}
        </svg>
      </button>
    </div>
  );
}

export function FileTable({
  rows,
  sortField,
  sortDirection,
  onSort,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onOpenFolder,
  onDownload,
  onRename,
  onMove,
  onDelete,
  onOpenMobileActions,
}: FileTableProps) {
  const allSelected = rows.length > 0 && rows.every((row) => selectedIds.has(row.id));
  const someSelected = rows.some((row) => selectedIds.has(row.id));

  function headerButton(field: SortField, label: string) {
    const active = sortField === field;
    return (
      <button type="button" className="pv-file-table__sort-btn" onClick={() => onSort(field)}>
        {label}
        {active && <SortIcon direction={sortDirection} />}
      </button>
    );
  }

  return (
    <div className="pv-file-table-wrap">
      {/* Desktop table */}
      <table className="pv-file-table">
        <thead>
          <tr>
            <th className="pv-file-table__checkbox-cell">
              <input
                type="checkbox"
                aria-label="Select all files and folders"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected && !allSelected;
                }}
                onChange={onToggleSelectAll}
              />
            </th>
            <th aria-sort={sortField === 'name' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}>
              {headerButton('name', 'Name')}
            </th>
            <th aria-sort={sortField === 'sizeBytes' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}>
              {headerButton('sizeBytes', 'Size')}
            </th>
            <th aria-sort={sortField === 'modifiedAt' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}>
              {headerButton('modifiedAt', 'Last changed')}
            </th>
            <th className="pv-file-table__actions-cell" aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((node) => {
            const isFolder = node.type === 'folder';
            return (
              <tr
                key={node.id}
                className={selectedIds.has(node.id) ? 'pv-file-table__row--selected' : ''}
                onClick={() => isFolder && onOpenFolder(node.id)}
                style={isFolder ? { cursor: 'pointer' } : undefined}
              >
                <td onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`Select ${node.name}`}
                    checked={selectedIds.has(node.id)}
                    onChange={() => onToggleSelect(node.id)}
                  />
                </td>
                <td>
                  <div className="pv-file-table__name">
                    <FileTypeIcon node={node} />
                    <span>{node.name}</span>
                    <StateBadge node={node} />
                  </div>
                </td>
                <td className="pv-file-table__muted">{isFolder ? '—' : formatBytes(node.sizeBytes ?? 0)}</td>
                <td className="pv-file-table__muted">{formatDate(node.modifiedAt)}</td>
                <td>
                  <RowActions node={node} onDownload={onDownload} onRename={onRename} onMove={onMove} onDelete={onDelete} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Mobile stacked cards */}
      <ul className="pv-file-cards">
        {rows.map((node) => {
          const isFolder = node.type === 'folder';
          return (
            <li
              key={node.id}
              className="pv-file-cards__row"
              onClick={() => isFolder && onOpenFolder(node.id)}
            >
              <FileTypeIcon node={node} size={20} />
              <div className="pv-file-cards__text">
                <p className="pv-file-cards__name">
                  {node.name}
                  <StateBadge node={node} />
                </p>
                <p className="pv-file-cards__meta">
                  {isFolder ? 'Folder' : formatBytes(node.sizeBytes ?? 0)} · {formatDate(node.modifiedAt)}
                </p>
              </div>
              <button
                type="button"
                className="pv-file-cards__more"
                aria-label={`Actions for ${node.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenMobileActions(node);
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  {ACTION_ICONS.more}
                </svg>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function FileTableSkeleton({ rowCount = 6 }: { rowCount?: number }) {
  return (
    <div className="pv-file-table-wrap">
      <table className="pv-file-table pv-file-table--skeleton">
        <thead>
          <tr>
            <th className="pv-file-table__checkbox-cell" />
            <th>Name</th>
            <th>Size</th>
            <th>Last changed</th>
            <th className="pv-file-table__actions-cell" aria-hidden="true" />
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rowCount }).map((_, index) => (
            <tr key={index}>
              <td>
                <SkeletonBlock width="16px" height="16px" radius="4px" />
              </td>
              <td>
                <div className="pv-file-table__name">
                  <SkeletonBlock width="16px" height="16px" radius="4px" />
                  <SkeletonBlock width={`${180 - index * 8}px`} height="12px" />
                </div>
              </td>
              <td>
                <SkeletonBlock width="56px" height="12px" />
              </td>
              <td>
                <SkeletonBlock width="88px" height="12px" />
              </td>
              <td />
            </tr>
          ))}
        </tbody>
      </table>

      <ul className="pv-file-cards pv-file-cards--skeleton">
        {Array.from({ length: rowCount }).map((_, index) => (
          <li key={index} className="pv-file-cards__row">
            <SkeletonBlock width="20px" height="20px" radius="4px" />
            <div className="pv-file-cards__text">
              <SkeletonBlock width={`${160 - index * 6}px`} height="13px" />
              <SkeletonBlock width="96px" height="11px" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
