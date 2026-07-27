import { forwardRef, useId } from 'react';
import type { InputHTMLAttributes } from 'react';
import './Checkbox.css';

interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  error?: string;
}

/** Design.md §6.4 core input vocabulary — a labelled, accessible checkbox matching Input/Select's field conventions. */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, error, id, className, ...rest },
  ref,
) {
  const generatedId = useId();
  const checkboxId = id ?? generatedId;
  const errorId = error ? `${checkboxId}-error` : undefined;

  return (
    <div className="pv-checkbox-field">
      <label className="pv-checkbox" htmlFor={checkboxId}>
        <input
          ref={ref}
          id={checkboxId}
          type="checkbox"
          className={['pv-checkbox__input', className ?? ''].filter(Boolean).join(' ')}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          {...rest}
        />
        <span className="pv-checkbox__box" aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M1.5 5.2l2.3 2.3L8.5 2.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className="pv-checkbox__label">{label}</span>
      </label>
      {error && (
        <p className="pv-checkbox-field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
});
