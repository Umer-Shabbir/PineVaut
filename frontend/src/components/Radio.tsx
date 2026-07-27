import { forwardRef, useId } from 'react';
import type { InputHTMLAttributes } from 'react';
import './Radio.css';

interface RadioProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  error?: string;
}

/** Design.md §6.4 core input vocabulary — a labelled, accessible radio matching Input/Select's field conventions. */
export const Radio = forwardRef<HTMLInputElement, RadioProps>(function Radio(
  { label, error, id, className, ...rest },
  ref,
) {
  const generatedId = useId();
  const radioId = id ?? generatedId;
  const errorId = error ? `${radioId}-error` : undefined;

  return (
    <div className="pv-radio-field">
      <label className="pv-radio" htmlFor={radioId}>
        <input
          ref={ref}
          id={radioId}
          type="radio"
          className={['pv-radio__input', className ?? ''].filter(Boolean).join(' ')}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          {...rest}
        />
        <span className="pv-radio__dot" aria-hidden="true" />
        <span className="pv-radio__label">{label}</span>
      </label>
      {error && (
        <p className="pv-radio-field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
});
