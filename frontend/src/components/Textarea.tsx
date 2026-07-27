import { forwardRef, useId } from 'react';
import type { TextareaHTMLAttributes } from 'react';
import '@/components/Input.css';
import './Textarea.css';

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  error?: string;
  hint?: string;
}

/** Design.md §6.4 core input vocabulary — the multi-line field, styled to match Input/Select. */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, error, hint, id, className, rows = 4, ...rest },
  ref,
) {
  const generatedId = useId();
  const textareaId = id ?? generatedId;
  const errorId = error ? `${textareaId}-error` : undefined;
  const hintId = hint ? `${textareaId}-hint` : undefined;

  return (
    <div className="pv-field">
      <label className="pv-field__label" htmlFor={textareaId}>
        {label}
      </label>
      <textarea
        ref={ref}
        id={textareaId}
        rows={rows}
        className={['pv-field__input', 'pv-textarea', error ? 'pv-field__input--error' : '', className ?? '']
          .filter(Boolean)
          .join(' ')}
        aria-invalid={error ? true : undefined}
        aria-describedby={[errorId, hintId].filter(Boolean).join(' ') || undefined}
        {...rest}
      />
      {hint && !error && (
        <p className="pv-field__hint" id={hintId}>
          {hint}
        </p>
      )}
      {error && (
        <p className="pv-field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
});
