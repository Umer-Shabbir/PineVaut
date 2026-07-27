import { forwardRef, useId, useState } from 'react';
import type { InputHTMLAttributes } from 'react';
import './Input.css';
import './PasswordInput.css';

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  error?: string;
  hint?: string;
}

export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput({ label, error, hint, id, className, ...rest }, ref) {
    const [revealed, setRevealed] = useState(false);
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const errorId = error ? `${inputId}-error` : undefined;
    const hintId = hint ? `${inputId}-hint` : undefined;

    return (
      <div className="pv-field">
        <label className="pv-field__label" htmlFor={inputId}>
          {label}
        </label>
        <div className="pv-password">
          <input
            ref={ref}
            id={inputId}
            type={revealed ? 'text' : 'password'}
            className={[
              'pv-field__input',
              'pv-password__input',
              error ? 'pv-field__input--error' : '',
              className ?? '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-invalid={error ? true : undefined}
            aria-describedby={[errorId, hintId].filter(Boolean).join(' ') || undefined}
            {...rest}
          />
          <button
            type="button"
            className="pv-password__toggle"
            onClick={() => setRevealed((v) => !v)}
            aria-label={revealed ? 'Hide password' : 'Show password'}
            aria-pressed={revealed}
          >
            {revealed ? (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2 2L14 14M6.6 6.7a2 2 0 0 0 2.7 2.7M4.2 4.4C2.6 5.4 1.4 7 1 8c.9 2.2 3.4 5.5 7 5.5 1.2 0 2.3-.3 3.2-.9M8 2.5c3.6 0 6.1 3.3 7 5.5a10 10 0 0 1-1.6 2.4"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M1 8c.9-2.2 3.4-5.5 7-5.5S14.1 5.8 15 8c-.9 2.2-3.4 5.5-7 5.5S1.9 10.2 1 8Z"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinejoin="round"
                />
                <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            )}
          </button>
        </div>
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
  },
);
