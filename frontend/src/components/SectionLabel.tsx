import type { ReactNode } from 'react';
import './SectionLabel.css';

interface SectionLabelProps {
  children: ReactNode;
  /**
   * The label names a region, so it defaults to a real heading. Drop to a `<p>` only where the
   * region already has one and this would be a second, competing title for the same content.
   */
  as?: 'h2' | 'h3' | 'p';
}

/**
 * DESIGN.md §6.4 — the eyebrow that names a block of content: 11px, uppercase, opened up to
 * +0.06em, `--text-muted`.
 *
 * It is the one deliberate exception to the sentence-case rule in §6.2, and the exception is what
 * makes it work: because nothing else on the screen is uppercase, an eyebrow is legible as a label
 * rather than as a heading, which lets a card be titled without a second `<h2>` shouting over the
 * page's `<h1>`. Used both inside a card and standing above a group of them.
 */
export function SectionLabel({ children, as: Tag = 'h2' }: SectionLabelProps) {
  return <Tag className="pv-section-label">{children}</Tag>;
}
