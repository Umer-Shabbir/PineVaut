import type { FileNode, SortDirection, SortField } from '@/types/files';

/** Folders always sort above files, regardless of the active column (Screens.md #5). */
export function sortNodes(nodes: FileNode[], field: SortField, direction: SortDirection): FileNode[] {
  const factor = direction === 'asc' ? 1 : -1;

  return [...nodes].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;

    switch (field) {
      case 'name':
        return factor * a.name.localeCompare(b.name);
      case 'sizeBytes':
        return factor * ((a.sizeBytes ?? 0) - (b.sizeBytes ?? 0));
      case 'modifiedAt':
        return factor * (new Date(a.modifiedAt).getTime() - new Date(b.modifiedAt).getTime());
      default:
        return 0;
    }
  });
}

/** Default sort direction when a column is first selected. */
export function defaultDirectionFor(field: SortField): SortDirection {
  return field === 'name' ? 'asc' : 'desc';
}
