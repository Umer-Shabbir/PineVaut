import type { KeyboardEvent } from 'react';
import './SegmentedControl.css';

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** Disabled segments still render, so the set of possible views stays visible and stable. */
  disabled?: boolean;
}

interface SegmentedControlProps<T extends string> {
  /** Names the group for screen readers — "Pool view", not "Filter". Never rendered. */
  label: string;
  segments: Segment<T>[];
  value: T;
  onChange: (value: T) => void;
}

/**
 * DESIGN.md §6.4 — a small set of mutually exclusive views of the same content, all of them worth
 * seeing at a glance even when unselected.
 *
 * A `radiogroup` rather than a row of buttons, because that is what it is: arrow keys move between
 * segments and only the selected one is a tab stop, which is the behaviour a keyboard user expects
 * from something that looks like this. Use it where the options are few and stable; a select is
 * still right for a long or growing list.
 */
export function SegmentedControl<T extends string>({
  label,
  segments,
  value,
  onChange,
}: SegmentedControlProps<T>) {
  const selectable = segments.filter((s) => !s.disabled);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (delta === 0 || selectable.length === 0) return;
    event.preventDefault();
    const current = selectable.findIndex((s) => s.value === value);
    // Wraps, which is what a radiogroup does — the set is small enough that running off the end and
    // coming back round is quicker than reversing.
    const next = selectable[(current + delta + selectable.length) % selectable.length];
    onChange(next.value);
  }

  return (
    <div className="pv-segmented" role="radiogroup" aria-label={label} onKeyDown={handleKeyDown}>
      {segments.map((segment) => {
        const selected = segment.value === value;
        return (
          <button
            key={segment.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={segment.disabled}
            tabIndex={selected ? 0 : -1}
            className={`pv-segmented__item${selected ? ' pv-segmented__item--selected' : ''}`}
            onClick={() => onChange(segment.value)}
          >
            {segment.label}
          </button>
        );
      })}
    </div>
  );
}
