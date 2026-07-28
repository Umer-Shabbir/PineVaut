// Inline file preview (DESIGN.md §4.8, ARCHITECTURE.md §8 `?disposition=inline`).
//
// **Why the bytes come through `fetch` into a blob here, when a download deliberately does not.**
// `api/download.ts` argues a download must be a plain navigation so the file streams to disk instead of
// through memory — and that argument is exactly why previewing is capped (`previewMaxBytes`,
// ARCHITECTURE.md §11). Inside that cap a blob is the right shape and a navigation is not: the object URL
// is same-origin and revocable, so an `<img>` or an `<iframe>` can render it without the API's own origin
// being what the browser is sitting on, and closing the overlay releases the bytes immediately.
//
// A preview never renders anything the server did not agree to render inline. The allowlist is the
// server's (`backend/src/routes/download.ts`) — SVG and HTML are absent from it, because an inline SVG can
// carry a script and rendering one from the API origin would be stored XSS against the origin that holds
// the session cookie. `previewKindFor` mirrors the same list so a click on an unpreviewable file offers a
// download instead of opening an empty box.
import { useEffect, useRef, useState } from 'react';
import { previewKindFor, previewUrl } from '@/api/download';
import type { PreviewKind } from '@/api/download';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { SkeletonBlock } from '@/components/Skeleton';
import { formatBytes, formatDate } from '@/lib/format';
import type { FileNode } from '@/types/files';
import './PreviewOverlay.css';

interface PreviewOverlayProps {
  node: FileNode;
  /** The household's cap, from `GET /api/me` — not a constant, so an admin moving it takes effect. */
  previewMaxBytes: number;
  onClose: () => void;
  onDownload: (node: FileNode) => void;
  /** Moving through a folder without closing and reopening. Null when there is nothing that way. */
  onStep?: (delta: 1 | -1) => void;
  hasPrevious?: boolean;
  hasNext?: boolean;
}

/** What the overlay is currently doing. `unsupported` is a state, not an error — it offers the download. */
type LoadState =
  | { phase: 'loading' }
  | { phase: 'ready'; url: string; text?: string }
  | { phase: 'failed'; message: string };

const CloseIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 4l8 8m0-8l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

const ChevronIcon = ({ direction }: { direction: 'left' | 'right' }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d={direction === 'left' ? 'M10 3.5L5.5 8l4.5 4.5' : 'M6 3.5L10.5 8 6 12.5'}
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * The smallest markdown renderer that is honest about being one.
 *
 * It handles headings, bold, italic, inline code, fenced code, links, and bullet lists — and everything it
 * does not recognise stays as plain text. That is the whole design: **it never produces HTML from the
 * file's bytes**, it produces React elements from matched patterns, so there is no `dangerouslySetInnerHTML`
 * anywhere and no path by which a member's file can inject markup into the app's own origin. A real
 * markdown library would be a new dependency (AGENTS.md §10) and would bring HTML passthrough with it,
 * which is the one feature this must not have.
 */
function renderMarkdown(source: string) {
  const lines = source.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];
  let codeLines: string[] | null = null;

  function flushList() {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`ul-${blocks.length}`} className="pv-preview-md__list">
        {listItems}
      </ul>,
    );
    listItems = [];
  }

  function inline(text: string, keyPrefix: string): React.ReactNode[] {
    const out: React.ReactNode[] = [];
    // One pass, longest-first alternation, so `**bold**` is not read as two italics.
    const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]+\))/g;
    let last = 0;
    let match: RegExpExecArray | null;
    let index = 0;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > last) out.push(text.slice(last, match.index));
      const token = match[0];
      const key = `${keyPrefix}-${index}`;
      index += 1;
      if (token.startsWith('**')) out.push(<strong key={key}>{token.slice(2, -2)}</strong>);
      else if (token.startsWith('`')) out.push(<code key={key}>{token.slice(1, -1)}</code>);
      else if (token.startsWith('[')) {
        const label = token.slice(1, token.indexOf(']'));
        const href = token.slice(token.indexOf('(') + 1, -1);
        // `rel` and `target` because the destination is text out of somebody's file: it must not be able to
        // reach back into this tab (`window.opener`) or take the app's referrer with it.
        out.push(
          <a key={key} href={href} target="_blank" rel="noreferrer noopener">
            {label}
          </a>,
        );
      } else out.push(<em key={key}>{token.slice(1, -1)}</em>);
      last = match.index + token.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  // A plain loop rather than forEach: the fenced-code flag below is reassigned across iterations, and
  // TypeScript cannot follow that through a callback — inside one it narrows the flag to null and the
  // final flush after the loop becomes unreachable in its eyes.
  for (const [i, line] of lines.entries()) {
    if (line.trimStart().startsWith('```')) {
      if (codeLines === null) {
        flushList();
        codeLines = [];
      } else {
        blocks.push(
          <pre key={`pre-${i}`} className="pv-preview-md__code">
            <code>{codeLines.join('\n')}</code>
          </pre>,
        );
        codeLines = null;
      }
      continue;
    }
    if (codeLines !== null) {
      codeLines.push(line);
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flushList();
      const level = heading[1].length;
      const Tag = (['h2', 'h3', 'h4', 'h5'] as const)[level - 1];
      // h1 is deliberately not produced: the page's own heading is the h1, and a file's contents must not
      // compete with it in the document outline (DESIGN.md §6.3).
      blocks.push(
        <Tag key={`h-${i}`} className="pv-preview-md__heading">
          {inline(heading[2], `h-${i}`)}
        </Tag>,
      );
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      listItems.push(<li key={`li-${i}`}>{inline(bullet[1], `li-${i}`)}</li>);
      continue;
    }

    if (line.trim() === '') {
      flushList();
      continue;
    }

    flushList();
    blocks.push(
      <p key={`p-${i}`} className="pv-preview-md__para">
        {inline(line, `p-${i}`)}
      </p>,
    );
  }

  flushList();
  if (codeLines !== null) {
    blocks.push(
      <pre key="pre-last" className="pv-preview-md__code">
        <code>{codeLines.join('\n')}</code>
      </pre>,
    );
  }
  return blocks;
}

/** Text bigger than this is truncated with a note — a preview is a look, not an editor. */
const TEXT_PREVIEW_LIMIT = 512 * 1024;

export function PreviewOverlay({
  node,
  previewMaxBytes,
  onClose,
  onDownload,
  onStep,
  hasPrevious = false,
  hasNext = false,
}: PreviewOverlayProps) {
  const kind = previewKindFor(node, previewMaxBytes);
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const closeRef = useRef<HTMLButtonElement>(null);

  /**
   * Back to loading whenever the file changes — adjusted during render rather than in the effect below,
   * which is the pattern the rest of this codebase uses (`RenameDialog`) and the one the lint rule asks for:
   * a synchronous `setState` inside an effect is a second render nobody needed
   * (https://react.dev/learn/you-might-not-need-an-effect). Without it, stepping to the next photo would
   * show the previous one until the new bytes arrived.
   */
  const [loadingFor, setLoadingFor] = useState(node.id);
  if (loadingFor !== node.id) {
    setLoadingFor(node.id);
    setState({ phase: 'loading' });
  }

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowLeft' && hasPrevious) onStep?.(-1);
      if (event.key === 'ArrowRight' && hasNext) onStep?.(1);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, onStep, hasPrevious, hasNext]);

  useEffect(() => {
    if (!kind) return;
    let objectUrl: string | null = null;
    let cancelled = false;

    // `credentials: 'include'` because the session is a cookie and the API may be on another origin
    // (ARCHITECTURE.md §9). The server authorizes the node against that session either way.
    fetch(previewUrl(node.id), { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(
            response.status === 404
              ? "That file isn't there any more."
              : "This file couldn't be opened. You can still download it.",
          );
        }
        if (kind === 'text' || kind === 'markdown') {
          const blob = await response.blob();
          const slice = blob.size > TEXT_PREVIEW_LIMIT ? blob.slice(0, TEXT_PREVIEW_LIMIT) : blob;
          const text = await slice.text();
          if (cancelled) return;
          setState({ phase: 'ready', url: '', text });
          return;
        }
        const blob = await response.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ phase: 'ready', url: objectUrl });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          phase: 'failed',
          message:
            error instanceof Error ? error.message : "This file couldn't be opened. You can still download it.",
        });
      });

    return () => {
      cancelled = true;
      // Released as soon as the overlay closes or the file changes, rather than left for the page's
      // lifetime: these are a member's plaintext bytes and there is no reason to keep them in memory.
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [node.id, kind]);

  return (
    <div className="pv-preview" role="dialog" aria-modal="true" aria-label={`Preview of ${node.name}`}>
      <div className="pv-preview__bar">
        <div className="pv-preview__meta">
          <p className="pv-preview__name">{node.name}</p>
          <p className="pv-preview__sub">
            {formatBytes(node.sizeBytes ?? 0)} · {formatDate(node.modifiedAt)}
          </p>
        </div>
        <div className="pv-preview__bar-actions">
          <Button variant="secondary" onClick={() => onDownload(node)}>
            Download
          </Button>
          <IconButton ref={closeRef} label="Close preview" onClick={onClose} icon={<CloseIcon />} />
        </div>
      </div>

      <div className="pv-preview__body">
        {onStep && hasPrevious && (
          <div className="pv-preview__step pv-preview__step--prev">
            <IconButton label="Previous file" onClick={() => onStep(-1)} icon={<ChevronIcon direction="left" />} />
          </div>
        )}

        <div className="pv-preview__stage">
          {!kind && (
            <PreviewFallback
              node={node}
              onDownload={onDownload}
              message={
                (node.sizeBytes ?? 0) > previewMaxBytes
                  ? `This file is larger than ${formatBytes(previewMaxBytes)}, so it opens by downloading instead.`
                  : "This kind of file can't be shown here."
              }
            />
          )}
          {kind && state.phase === 'loading' && (
            <div className="pv-preview__loading">
              <SkeletonBlock width="100%" height="220px" radius="var(--radius-card)" />
              {/* Said out loud because it is genuinely slow and honest about why: the file is being pulled
                  back out of Google, decrypted and reassembled (DESIGN.md §5 "honest about being
                  cloud-backed" — nothing appears to hang). */}
              <p className="pv-preview__loading-note">Fetching this file from your vault…</p>
            </div>
          )}
          {kind && state.phase === 'failed' && (
            <PreviewFallback node={node} onDownload={onDownload} message={state.message} />
          )}
          {kind && state.phase === 'ready' && (
            <PreviewContent kind={kind} url={state.url} text={state.text} name={node.name} />
          )}
        </div>

        {onStep && hasNext && (
          <div className="pv-preview__step pv-preview__step--next">
            <IconButton label="Next file" onClick={() => onStep(1)} icon={<ChevronIcon direction="right" />} />
          </div>
        )}
      </div>
    </div>
  );
}

function PreviewContent({
  kind,
  url,
  text,
  name,
}: {
  kind: PreviewKind;
  url: string;
  text?: string;
  name: string;
}) {
  if (kind === 'image') return <img className="pv-preview__image" src={url} alt={name} />;
  if (kind === 'pdf') {
    return (
      // `sandbox` with nothing allowed: a PDF viewer needs no script from us, and the server sends its own
      // restrictive CSP on the same response. Belt and braces at both ends of one connection.
      <iframe className="pv-preview__frame" src={url} title={`${name} preview`} sandbox="" />
    );
  }
  if (kind === 'markdown') return <div className="pv-preview-md">{renderMarkdown(text ?? '')}</div>;
  return <pre className="pv-preview__text">{text}</pre>;
}

function PreviewFallback({
  node,
  onDownload,
  message,
}: {
  node: FileNode;
  onDownload: (node: FileNode) => void;
  message: string;
}) {
  return (
    <div className="pv-preview__fallback">
      <p className="pv-preview__fallback-text">{message}</p>
      <Button onClick={() => onDownload(node)}>Download instead</Button>
    </div>
  );
}
