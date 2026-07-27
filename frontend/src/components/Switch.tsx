import { forwardRef, useId } from 'react';
import type { InputHTMLAttributes } from 'react';
import './Switch.css';

interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  error?: string;
}

/**
 * Design.md §6.4 core input vocabulary — a labelled, accessible switch. The
 * on/off track mirrors the visual already established for the theme toggle
 * in UserMenu.tsx, just larger and standalone rather than embedded in a menu
 * item.
 */
export const Switch = forwardRef<HTMLInputElement, SwitchProps>(function Switch(
  { label, error, id, className, ...rest },
  ref,
) {
  const generatedId = useId();
  const switchId = id ?? generatedId;
  const errorId = error ? `${switchId}-error` : undefined;

  return (
    <div className="pv-switch-field">
      <label className="pv-switch" htmlFor={switchId}>
        <input
          ref={ref}
          id={switchId}
          type="checkbox"
          role="switch"
          className={['pv-switch__input', className ?? ''].filter(Boolean).join(' ')}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          {...rest}
        />
        <span className="pv-switch__track" aria-hidden="true">
          <span className="pv-switch__knob" />
        </span>
        <span className="pv-switch__label">{label}</span>
      </label>
      {error && (
        <p className="pv-switch-field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
});
