import './PasswordStrength.css';

interface PasswordStrengthProps {
  password: string;
}

type Strength = { label: string; score: 0 | 1 | 2 | 3 | 4; tone: 'danger' | 'warning' | 'success' };

function scorePassword(password: string): Strength {
  if (password.length === 0) {
    return { label: '', score: 0, tone: 'danger' };
  }

  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;

  if (password.length < 8) {
    return { label: 'Too short', score: 1, tone: 'danger' };
  }
  if (score <= 2) {
    return { label: 'Weak', score: 1, tone: 'danger' };
  }
  if (score === 3) {
    return { label: 'Fair', score: 2, tone: 'warning' };
  }
  if (score === 4) {
    return { label: 'Good', score: 3, tone: 'warning' };
  }
  return { label: 'Strong', score: 4, tone: 'success' };
}

export function PasswordStrength({ password }: PasswordStrengthProps) {
  const strength = scorePassword(password);

  if (password.length === 0) {
    return null;
  }

  return (
    <div className="pv-strength" aria-live="polite">
      <div className="pv-strength__bars">
        {[1, 2, 3, 4].map((step) => (
          <span
            key={step}
            className={[
              'pv-strength__bar',
              step <= strength.score ? `pv-strength__bar--${strength.tone}` : '',
            ]
              .filter(Boolean)
              .join(' ')}
          />
        ))}
      </div>
      <span className={`pv-strength__label pv-strength__label--${strength.tone}`}>
        {strength.label}
      </span>
    </div>
  );
}
