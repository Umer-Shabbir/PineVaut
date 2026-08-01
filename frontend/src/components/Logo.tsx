import logoIcon from '@/Assets/LogoIcon.png';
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
 * PineVault Brand Design System v1.0 §1 — the secondary lockup for in-app use: the icon (pine +
 * cloud + vault, cropped from the brand mark) plus the wordmark, no tagline. The full primary
 * lockup with the tagline belongs to marketing surfaces, not the dashboard chrome.
 *
 * The icon is a raster (the source logo is illustrated with gradients, not a shape that reduces to
 * a clean single-colour line drawing), so unlike the previous drawn hexagon it does not inherit
 * `currentColor` — it is the same image in both themes, which the brand mark is designed for: its
 * background is transparent-safe white space rather than an accent tile.
 */
export function Logo({ markOnly = false }: LogoProps) {
  return (
    <span className="pv-logo">
      <img className="pv-logo__mark" src={logoIcon} alt="" width={28} height={28} />
      <span className={markOnly ? 'pv-logo__word pv-logo__word--hidden' : 'pv-logo__word'}>PineVault</span>
    </span>
  );
}
