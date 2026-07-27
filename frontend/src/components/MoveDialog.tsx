import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { FormBanner } from '@/components/FormBanner';
import type { FileNode } from '@/types/files';
import './MoveDialog.css';

interface MoveDialogProps {
  open: boolean;
  itemLabel: string;
  /** What the top of the tree is called — the current space's name (DESIGN.md §3). */
  rootLabel: string;
  nodes: FileNode[];
  currentParentId: string | null;
  excludedIds: Set<string>;
  submitting?: boolean;
  serverError?: string | null;
  onSubmit: (targetId: string | null) => void;
  onCancel: () => void;
}

function ancestorIds(nodes: FileNode[], parentId: string | null): Set<string> {
  const ids = new Set<string>();
  let current = parentId;
  while (current !== null) {
    ids.add(current);
    const node = nodes.find((n) => n.id === current);
    current = node ? node.parentId : null;
  }
  return ids;
}

interface TreeNodeProps {
  node: FileNode;
  depth: number;
  foldersByParent: Map<string | null, FileNode[]>;
  expandedIds: Set<string>;
  onToggleExpand: (id: string) => void;
  selectedId: string | null | undefined;
  currentParentId: string | null;
  excludedIds: Set<string>;
  onSelect: (id: string) => void;
}

function TreeRow({
  label,
  depth,
  hasChildren,
  isExpanded,
  onToggleExpand,
  isSelected,
  isCurrent,
  isExcluded,
  icon,
  onSelect,
}: {
  label: string;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  onToggleExpand?: () => void;
  isSelected: boolean;
  isCurrent: boolean;
  isExcluded: boolean;
  icon: ReactNode;
  onSelect: () => void;
}) {
  return (
    <div className="pv-move-tree__row" style={{ paddingLeft: depth * 20 }}>
      {hasChildren ? (
        <button
          type="button"
          className={`pv-move-tree__chevron${isExpanded ? ' pv-move-tree__chevron--open' : ''}`}
          onClick={onToggleExpand}
          aria-label={isExpanded ? `Collapse ${label}` : `Expand ${label}`}
          aria-expanded={isExpanded}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M3 2l4 3-4 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : (
        <span className="pv-move-tree__spacer" aria-hidden="true" />
      )}
      <button
        type="button"
        className={`pv-move-tree__label${isSelected ? ' pv-move-tree__label--selected' : ''}${isExcluded ? ' pv-move-tree__label--excluded' : ''}`}
        onClick={onSelect}
        disabled={isExcluded}
        aria-pressed={isSelected}
      >
        {icon}
        <span>{label}</span>
        {isCurrent && <span className="pv-move-tree__badge">Current location</span>}
        {isSelected && (
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" className="pv-move-tree__check">
            <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.2" />
            <path d="M4.4 7.2l1.8 1.8 3.4-3.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
    </div>
  );
}

function TreeNode({
  node,
  depth,
  foldersByParent,
  expandedIds,
  onToggleExpand,
  selectedId,
  currentParentId,
  excludedIds,
  onSelect,
}: TreeNodeProps) {
  const children = foldersByParent.get(node.id) ?? [];
  const hasChildren = children.length > 0;
  const isExpanded = expandedIds.has(node.id);
  const isExcluded = excludedIds.has(node.id);

  return (
    <li>
      <TreeRow
        label={node.name}
        depth={depth}
        hasChildren={hasChildren}
        isExpanded={isExpanded}
        onToggleExpand={() => onToggleExpand(node.id)}
        isSelected={selectedId === node.id}
        isCurrent={currentParentId === node.id}
        isExcluded={isExcluded}
        icon={<FileTypeIcon node={{ type: 'folder', name: node.name }} size={16} />}
        onSelect={() => onSelect(node.id)}
      />
      {hasChildren && isExpanded && (
        <ul className="pv-move-tree__children">
          {children.map((child) => (
            <TreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              foldersByParent={foldersByParent}
              expandedIds={expandedIds}
              onToggleExpand={onToggleExpand}
              selectedId={selectedId}
              currentParentId={currentParentId}
              excludedIds={excludedIds}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Screens.md Screen 7 — Move: a compact folder tree with expandable branches,
 * the current location marked, primary disabled until somewhere different is
 * chosen.
 */
export function MoveDialog({
  open,
  itemLabel,
  rootLabel,
  nodes,
  currentParentId,
  excludedIds,
  submitting = false,
  serverError = null,
  onSubmit,
  onCancel,
}: MoveDialogProps) {
  const [selectedId, setSelectedId] = useState<string | null | undefined>(undefined);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [prevOpen, setPrevOpen] = useState(open);

  const foldersByParent = useMemo(() => {
    const map = new Map<string | null, FileNode[]>();
    nodes
      .filter((n) => n.type === 'folder')
      .forEach((n) => {
        const list = map.get(n.parentId) ?? [];
        list.push(n);
        map.set(n.parentId, list);
      });
    return map;
  }, [nodes]);

  // Reset the picker when the dialog opens — adjusting state during render
  // (rather than in an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSelectedId(undefined);
      setExpandedIds(ancestorIds(nodes, currentParentId));
    }
  }

  function toggleExpand(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const rootChildren = foldersByParent.get(null) ?? [];
  const canSubmit = selectedId !== undefined && selectedId !== currentParentId;

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-move-title">
      <h2 className="pv-dialog__title" id="pv-move-title">
        Move {itemLabel}
      </h2>
      <div className="pv-dialog__body">
        {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}
        <div className="pv-move-tree" role="tree" aria-label="Choose a destination folder">
          <TreeRow
            label={rootLabel}
            depth={0}
            hasChildren={false}
            isExpanded={false}
            isSelected={selectedId === null}
            isCurrent={currentParentId === null}
            isExcluded={false}
            icon={<FileTypeIcon node={{ type: 'folder', name: rootLabel }} size={16} />}
            onSelect={() => setSelectedId(null)}
          />
          <ul className="pv-move-tree__children pv-move-tree__children--root">
            {rootChildren.map((node) => (
              <TreeNode
                key={node.id}
                node={node}
                depth={1}
                foldersByParent={foldersByParent}
                expandedIds={expandedIds}
                onToggleExpand={toggleExpand}
                selectedId={selectedId}
                currentParentId={currentParentId}
                excludedIds={excludedIds}
                onSelect={(id) => setSelectedId(id)}
              />
            ))}
          </ul>
        </div>
      </div>
      <div className="pv-dialog__footer">
        <Button variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        <Button size="sm" onClick={() => onSubmit(selectedId as string | null)} disabled={!canSubmit} loading={submitting}>
          Move here
        </Button>
      </div>
    </Dialog>
  );
}
