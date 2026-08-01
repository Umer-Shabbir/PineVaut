// Search across a member's own tree, and the three lenses over it (DESIGN.md §4.8).
//
// One page for both, because a lens *is* a saved filter set: Recent is "sort by modified", Starred is
// "where starred", Large files is "files, biggest first". Two pages would mean two places where "recent"
// is defined, and they would drift.
//
// **This page exists because metadata is plaintext** (ARCHITECTURE.md §6 Model 2). Under Model 3 it could
// not: §6 lists "no server-side previews/search" among that model's costs. Worth knowing here as well as
// in the service, because this is the screen that would have to go.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { listSpaces } from '@/api/spaces';
import { searchNodes } from '@/api/nodes';
import { downloadNode, downloadUnavailableReason, previewKindFor } from '@/api/download';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { PageHeader } from '@/components/PageHeader';
import { PreviewOverlay } from '@/components/PreviewOverlay';
import { SegmentedControl } from '@/components/SegmentedControl';
import { Select } from '@/components/Select';
import { SkeletonBlock } from '@/components/Skeleton';
import { StatusPill } from '@/components/StatusPill';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes, formatDate } from '@/lib/format';
import { useAuthOutletContext } from '@/lib/authContext';
import type { FileNode, LensKind, SearchHit } from '@/types/files';
import type { Space } from '@/types/spaces';
import './Search.css';

const SearchEmptyIcon = () => (
  <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <circle cx="12.5" cy="12.5" r="7" stroke="currentColor" strokeWidth="1.4" />
    <path d="M17.8 17.8 23 23" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

const StarEmptyIcon = () => (
  <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <path
      d="M14 4.5l3 6.1 6.7.9-4.9 4.7 1.2 6.7L14 19.7l-6 3.2 1.2-6.7L4.3 11.5l6.7-.9 3-6.1Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
  </svg>
);

/** What the page is showing. `find` is the filter form; the other three are lenses. */
type Mode = 'find' | LensKind;

const MODES: { value: Mode; label: string }[] = [
  { value: 'find', label: 'Search' },
  { value: 'recent', label: 'Recent' },
  { value: 'starred', label: 'Starred' },
  { value: 'large', label: 'Large files' },
];

/**
 * Size bands rather than two byte fields.
 *
 * "Bigger than 100 MB" is the question somebody actually has when they are looking for what is filling
 * their allowance; "minBytes = 104857600" is the same question expressed in a way nobody types correctly.
 * The API takes bytes and this is the vocabulary on top of it.
 */
const SIZE_BANDS = [
  { value: '', label: 'Any size' },
  { value: '0-1048576', label: 'Under 1 MB' },
  { value: '1048576-104857600', label: '1 MB – 100 MB' },
  { value: '104857600-1073741824', label: '100 MB – 1 GB' },
  { value: '1073741824-', label: 'Over 1 GB' },
];

const TYPE_OPTIONS = [
  { value: '', label: 'Files and folders' },
  { value: 'file', label: 'Files only' },
  { value: 'folder', label: 'Folders only' },
];

/** How long to wait after a keystroke before asking the server. */
const DEBOUNCE_MS = 250;

export default function Search() {
  const { user } = useAuthOutletContext();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const mode = (params.get('mode') as Mode | null) ?? 'find';
  const [name, setName] = useState(params.get('q') ?? '');
  const [debouncedName, setDebouncedName] = useState(name);
  const [type, setType] = useState('');
  const [sizeBand, setSizeBand] = useState('');
  const [modifiedAfter, setModifiedAfter] = useState('');
  const [modifiedBefore, setModifiedBefore] = useState('');
  const [spaceId, setSpaceId] = useState('');

  const [spaces, setSpaces] = useState<Space[]>([]);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedName(name), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [name]);

  useEffect(() => {
    let cancelled = false;
    listSpaces()
      .then((loaded) => {
        if (!cancelled) setSpaces(loaded);
      })
      .catch(() => {
        // A space filter that can't be offered is a missing convenience, not a broken page — the search
        // itself works across every space without it.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const [minBytes, maxBytes] = useMemo(() => {
    if (!sizeBand) return [undefined, undefined] as const;
    const [min, max] = sizeBand.split('-');
    return [min ? Number(min) : undefined, max ? Number(max) : undefined] as const;
  }, [sizeBand]);

  /**
   * Whether there is anything to ask about.
   *
   * A lens always has something (it is a filter in itself); the search form does not, and firing a request
   * for an empty form would list the member's entire tree newest-first — which is what Recent is, so it
   * would be the same page pretending to be a search result.
   */
  const hasQuery =
    mode !== 'find' ||
    Boolean(debouncedName.trim() || type || sizeBand || modifiedAfter || modifiedBefore || spaceId);

  /**
   * Clearing the previous answer when the question changes, adjusted during render rather than in the effect
   * below (react-hooks/set-state-in-effect, https://react.dev/learn/you-might-not-need-an-effect).
   *
   * Without it the page keeps showing the last result set while the new one is in flight, which for a search
   * is actively misleading: a member who narrows a filter would read the old, wider list as the answer.
   */
  const queryKey = JSON.stringify([mode, spaceId, debouncedName, type, sizeBand, modifiedAfter, modifiedBefore]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  if (loadedKey !== queryKey) {
    setLoadedKey(queryKey);
    setHits(null);
    setTotal(0);
    setError(null);
  }

  useEffect(() => {
    if (!hasQuery) return;
    let cancelled = false;

    searchNodes({
      lens: mode === 'find' ? undefined : mode,
      spaceId: spaceId || undefined,
      name: debouncedName.trim() || undefined,
      type: (type || undefined) as FileNode['type'] | undefined,
      minBytes,
      maxBytes,
      // Dates come out of `<input type="date">` as `YYYY-MM-DD`, which the server coerces. The end of the
      // range is pushed to the end of that day, because "before the 5th" meaning "before midnight on the
      // 5th" would silently exclude everything changed on the day the member named.
      modifiedAfter: modifiedAfter || undefined,
      modifiedBefore: modifiedBefore ? `${modifiedBefore}T23:59:59.999Z` : undefined,
      limit: 100,
    })
      .then((results) => {
        if (cancelled) return;
        setHits(results.results);
        setTotal(results.total);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(errorMessage(err));
        setHits([]);
      });

    return () => {
      cancelled = true;
    };
  }, [hasQuery, mode, spaceId, debouncedName, type, minBytes, maxBytes, modifiedAfter, modifiedBefore]);

  const setMode = useCallback(
    (next: Mode) => {
      const updated = new URLSearchParams(params);
      if (next === 'find') updated.delete('mode');
      else updated.set('mode', next);
      setParams(updated, { replace: true });
    },
    [params, setParams],
  );

  /**
   * Lands the file browser on a folder, in the space it belongs to.
   *
   * A search is global, so a hit can be in a space the browser isn't currently showing — passing both means
   * "Show" never opens the right folder id inside the wrong space, which would show an empty listing.
   */
  function openInFiles(space: string, folderId: string | null) {
    const query = new URLSearchParams({ spaceId: space });
    if (folderId) query.set('folderId', folderId);
    navigate(`/files?${query.toString()}`);
  }

  function clearFilters() {
    setName('');
    setDebouncedName('');
    setType('');
    setSizeBand('');
    setModifiedAfter('');
    setModifiedBefore('');
    setSpaceId('');
  }

  const previewable = useMemo(
    () => (hits ?? []).filter((hit) => previewKindFor(hit, user.previewMaxBytes) !== null),
    [hits, user.previewMaxBytes],
  );
  const previewIndex = previewable.findIndex((hit) => hit.id === previewId);
  const previewNode = previewIndex >= 0 ? previewable[previewIndex] : null;

  const filtersActive = Boolean(name || type || sizeBand || modifiedAfter || modifiedBefore || spaceId);

  return (
    <AppShell
      role={user.role}
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[{ id: null, label: 'Search' }]}
      onNavigateBreadcrumb={() => {}}
      onUploadClick={() => {}}
      maintenanceMode={user.maintenanceMode}
    >
      <PageHeader
        title="Find a file"
        description="Everything you have, across all of your spaces."
        actions={
          <SegmentedControl label="What to show" segments={MODES} value={mode} onChange={setMode} />
        }
      />

      {mode === 'find' && (
        <Card label="Filters" aside={filtersActive ? <Button variant="ghost" size="sm" onClick={clearFilters}>Clear</Button> : undefined}>
          <div className="pv-search__filters">
            <Input
              label="Name contains"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="budget, IMG_04, .pdf"
              autoFocus
            />
            <Select label="Kind" options={TYPE_OPTIONS} value={type} onChange={(e) => setType(e.target.value)} />
            <Select
              label="Size"
              options={SIZE_BANDS}
              value={sizeBand}
              onChange={(e) => setSizeBand(e.target.value)}
            />
            <Select
              label="Space"
              options={[{ value: '', label: 'All spaces' }, ...spaces.map((s) => ({ value: s.id, label: s.name }))]}
              value={spaceId}
              onChange={(e) => setSpaceId(e.target.value)}
            />
            <Input
              label="Changed after"
              type="date"
              value={modifiedAfter}
              onChange={(e) => setModifiedAfter(e.target.value)}
            />
            <Input
              label="Changed before"
              type="date"
              value={modifiedBefore}
              onChange={(e) => setModifiedBefore(e.target.value)}
            />
          </div>
        </Card>
      )}

      <Card
        label={MODES.find((m) => m.value === mode)?.label ?? 'Results'}
        aside={
          hits !== null && hits.length > 0 ? (
            <span className="pv-search__count">
              {/* "Showing 100 of 214" and "found 100" are different sentences, and only one of them is
                  true when the page is capped (DESIGN.md §6.5). */}
              {hits.length < total ? `Showing ${hits.length} of ${total}` : `${total} ${total === 1 ? 'item' : 'items'}`}
            </span>
          ) : undefined
        }
      >
        {error && <FormBanner tone="danger">{error}</FormBanner>}

        {!error && !hasQuery && (
          <EmptyState
            icon={<SearchEmptyIcon />}
            title="Search your vault"
            description="Type part of a name, or narrow by kind, size, space or date. Or pick Recent, Starred or Large files above."
          />
        )}

        {!error && hasQuery && hits === null && (
          <div className="pv-search__loading">
            <SkeletonBlock height="44px" radius="var(--radius-control)" />
            <SkeletonBlock height="44px" radius="var(--radius-control)" />
            <SkeletonBlock height="44px" radius="var(--radius-control)" />
          </div>
        )}

        {!error && hasQuery && hits !== null && hits.length === 0 && (
          <EmptyState
            icon={mode === 'starred' ? <StarEmptyIcon /> : <SearchEmptyIcon />}
            title={mode === 'starred' ? 'Nothing starred yet' : 'Nothing matched'}
            description={
              mode === 'starred'
                ? 'Star a file or folder from its row in Files and it will appear here.'
                : 'Try a shorter piece of the name, or widen the filters.'
            }
          />
        )}

        {!error && hits !== null && hits.length > 0 && (
          <ul className="pv-search__results">
            {hits.map((hit) => {
              const unavailable = downloadUnavailableReason(hit);
              const canPreview = previewKindFor(hit, user.previewMaxBytes) !== null;
              return (
                <li key={hit.id} className="pv-search__row">
                  <FileTypeIcon node={hit} />
                  <div className="pv-search__text">
                    <p className="pv-search__name">
                      {hit.name}
                      {hit.starredAt && (
                        <span className="pv-search__star" aria-label="Starred">
                          ★
                        </span>
                      )}
                      {hit.state === 'pending' && <StatusPill tone="info">Saving</StatusPill>}
                      {hit.state === 'error' && <StatusPill tone="danger">Didn't finish</StatusPill>}
                    </p>
                    <p className="pv-search__meta">
                      {/* The path is what makes a global result usable — two `IMG_0431.jpg` hits are
                          otherwise indistinguishable. */}
                      <span className="pv-search__path">{hit.path || 'Top level'}</span>
                      {' · '}
                      {hit.type === 'folder' ? 'Folder' : formatBytes(hit.sizeBytes ?? 0)}
                      {' · '}
                      {formatDate(hit.modifiedAt)}
                    </p>
                  </div>
                  <div className="pv-search__actions">
                    {hit.type === 'folder' ? (
                      <Button variant="secondary" size="sm" onClick={() => openInFiles(hit.spaceId, hit.id)}>
                        Open
                      </Button>
                    ) : (
                      <>
                        {canPreview && (
                          <Button variant="ghost" size="sm" onClick={() => setPreviewId(hit.id)}>
                            Preview
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={unavailable !== null}
                          title={unavailable ?? undefined}
                          onClick={() => downloadNode(hit.id)}
                        >
                          Download
                        </Button>
                        {/* "Show" rather than "Open": a search hit is most useful as a way to get to where
                            the thing lives, so this lands the browser on its folder. */}
                        <Button variant="ghost" size="sm" onClick={() => openInFiles(hit.spaceId, hit.parentId)}>
                          Show
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {previewNode && (
        <PreviewOverlay
          node={previewNode}
          previewMaxBytes={user.previewMaxBytes}
          onClose={() => setPreviewId(null)}
          onDownload={(node) => downloadNode(node.id)}
          onStep={(delta) => {
            const next = previewable[previewIndex + delta];
            if (next) setPreviewId(next.id);
          }}
          hasPrevious={previewIndex > 0}
          hasNext={previewIndex >= 0 && previewIndex < previewable.length - 1}
        />
      )}
    </AppShell>
  );
}
