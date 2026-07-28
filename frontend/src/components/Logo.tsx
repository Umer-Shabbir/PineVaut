import './Logo.css';

interface LogoProps {
  /**
   * Hide the wordmark visually where the product name is already the loudest thing on screen —
   * the auth card, whose `<h1>` sits directly under it. The name stays in the accessibility tree
   * either way, so the mark is never an unlabelled graphic.
   */
  markOnly?: boolean;
}

/**
 * DESIGN.md §6.4 — the brand lockup: a filled accent tile carrying a hexagon, plus the wordmark.
 *
 * The hexagon is the only decorative shape in the system and it earns its place by being the one
 * thing that has to be recognisable at 28px. It is drawn rather than imported so it inherits
 * `currentColor` and comes out right in both themes without a second asset.
 */
export function Logo({ markOnly = false }: LogoProps) {
  return (
    <span className="pv-logo">
      <span className="pv-logo__mark" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <path
            d="M8 1.9 13.3 5v6.1L8 14.1 2.7 11.1V5L8 1.9Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className={markOnly ? 'pv-logo__word pv-logo__word--hidden' : 'pv-logo__word'}>PineVault</span>
    </span>
  );
}
