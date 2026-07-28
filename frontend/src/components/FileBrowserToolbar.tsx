import { Button } from '@/components/Button';
import type { SortDirection, SortField } from '@/types/files';
import './FileBrowserToolbar.css';

interface FileBrowserToolbarProps {
  filterValue: string;
  onFilterChange: (value: string) => void;
  onNewFolder: () => void;
  /** Opens the directory picker (DESIGN.md §4.7). Dropping a folder works too, but not everyone drags. */
  onUploadFolder: () => void;
  /** Everything the member has, across spaces — the browser's filter only ever sees one folder. */
  onSearchEverywhere: () => void;
  sortField: SortField;
  sortDirection: SortDirection;
  onMobileSortChange: (field: SortField, direction: SortDirection) => void;
  selectedCount: number;
  onClearSelection: () => void;
  onBulkMove: () => void;
  onBulkDelete: () => void;
}

const SORT_OPTIONS: { value: string; label: string; field: SortField; direction: SortDirection }[] = [
  { value: 'name-asc', label: 'Name (A to Z)', field: 'name', direction: 'asc' },
  { value: 'name-desc', label: 'Name (Z to A)', field: 'name', direction: 'desc' },
  { value: 'sizeBytes-desc', label: 'Size (largest first)', field: 'sizeBytes', direction: 'desc' },
  { value: 'sizeBytes-asc', label: 'Size (smallest first)', field: 'sizeBytes', direction: 'asc' },
  { value: 'modifiedAt-desc', label: 'Last changed (newest)', field: 'modifiedAt', direction: 'desc' },
  { value: 'modifiedAt-asc', label: 'Last changed (oldest)', field: 'modifiedAt', direction: 'asc' },
];

export function FileBrowserToolbar({
  filterValue,
  onFilterChange,
  onNewFolder,
  onUploadFolder,
  onSearchEverywhere,
  sortField,
  sortDirection,
  onMobileSortChange,
  selectedCount,
  onClearSelection,
  onBulkMove,
  onBulkDelete,
}: FileBrowserToolbarProps) {
  if (selectedCount > 0) {
    return (
      <div className="pv-toolbar pv-toolbar--bulk">
        <div className="pv-toolbar__bulk-info">
          <button
            type="button"
            className="pv-toolbar__clear"
            onClick={onClearSelection}
            aria-label="Clear selection"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
          <span>{selectedCount} selected</span>
        </div>
        <div className="pv-toolbar__bulk-actions">
          <Button variant="secondary" size="sm" onClick={onBulkMove}>
            Move
          </Button>
          <Button variant="destructive" size="sm" onClick={onBulkDelete}>
            Delete
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="pv-toolbar">
      <div className="pv-toolbar__left">
        <Button variant="secondary" size="sm" onClick={onNewFolder}>
          New folder
        </Button>
        <Button variant="secondary" size="sm" onClick={onUploadFolder}>
          Upload a folder
        </Button>
      </div>

      <div className="pv-toolbar__right">
        <select
          className="pv-toolbar__sort"
          aria-label="Sort files"
          value={`${sortField}-${sortDirection}`}
          onChange={(event) => {
            const option = SORT_OPTIONS.find((o) => o.value === event.target.value);
            if (option) onMobileSortChange(option.field, option.direction);
          }}
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>

        <div className="pv-toolbar__filter">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <circle cx="6" cy="6" r="4" stroke="currentColor" strokeWidth="1.3" />
            <path d="M9 9l3.2 3.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
          <input
            type="text"
            aria-label="Filter in this folder"
            placeholder="Filter in this folder"
            value={filterValue}
            onChange={(event) => onFilterChange(event.target.value)}
          />
        </div>

        {/* The filter beside it only ever looks at this folder, which is exactly the moment somebody wants
            to look everywhere — so the way out sits next to the thing that fell short (DESIGN.md §4.8). */}
        <Button variant="ghost" size="sm" onClick={onSearchEverywhere}>
          Search everywhere
        </Button>
      </div>
    </div>
  );
}
