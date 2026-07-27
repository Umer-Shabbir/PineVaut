import { useState } from 'react';
import type { FormEvent } from 'react';
import { AuthCard } from '@/components/AuthCard';
import { PasswordInput } from '@/components/PasswordInput';
import { PasswordStrength } from '@/components/PasswordStrength';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import { changeOwnPassword } from '@/api/me';
import { signOut } from '@/api/auth';
import { errorMessage } from '@/lib/errorMessage';
import { takePendingPassword } from '@/lib/pendingCredential';
import './Auth.css';

interface FormErrors {
  password?: string;
  confirmPassword?: string;
}

interface SetPasswordProps {
  displayName: string;
  /** Re-reads the profile once the password is set, which is what lifts the gate in App.tsx. */
  onDone: () => void;
}

/**
 * Screens.md Screen 3 — the screen a member meets the first time they log in with a password the admin
 * handed them in person. The same centred card as log in, and no way past it: this renders *instead of*
 * the app shell rather than on top of it, so there is nothing behind to navigate back to (App.tsx).
 *
 * The tone Screen 3 asks for is "let's finish setting you up", not "you may not proceed" — hence the
 * copy leading with their account being ready rather than with what they can't do.
 */
export default function SetPassword({ displayName, onDone }: SetPasswordProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [needsRelogin, setNeedsRelogin] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const nextErrors: FormErrors = {};
    if (!password) nextErrors.password = 'Choose a password.';
    else if (password.length < 8) nextErrors.password = 'Use at least 8 characters.';
    if (!confirmPassword) nextErrors.confirmPassword = 'Confirm your password.';
    else if (confirmPassword !== password) nextErrors.confirmPassword = 'Passwords do not match.';

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    // Handed over from the log-in form one navigation ago (lib/pendingCredential.ts). Gone means the
    // page was reloaded, and the only honest way forward is to log in again — this app never keeps a
    // password anywhere that survives a reload.
    const currentPassword = takePendingPassword();
    if (!currentPassword) {
      setNeedsRelogin(true);
      return;
    }

    setSubmitting(true);
    try {
      await changeOwnPassword(currentPassword, password);
      onDone();
    } catch (err) {
      setServerError(errorMessage(err));
      setSubmitting(false);
    }
  }

  async function handleBackToLogin() {
    await signOut();
    window.location.assign('/login');
  }

  if (needsRelogin) {
    return (
      <AuthCard
        title="Log in once more"
        description="Setting your own password needs the one you just used, and reloading this page cleared it. Log in again and you'll come straight back here."
      >
        <Button type="button" fullWidth onClick={handleBackToLogin}>
          Back to log in
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Choose your own password"
      description={`Your account is ready, ${displayName}. The password you just used was set by your household's admin — pick your own to finish.`}
    >
      <form className="pv-auth-form" onSubmit={handleSubmit} noValidate>
        {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

        <div className="pv-auth-form__field-group">
          <PasswordInput
            label="New password"
            name="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setErrors((prev) => ({ ...prev, password: undefined }));
            }}
            error={errors.password}
            disabled={submitting}
          />
          <PasswordStrength password={password} />
        </div>

        <PasswordInput
          label="Confirm new password"
          name="confirmPassword"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => {
            setConfirmPassword(e.target.value);
            setErrors((prev) => ({ ...prev, confirmPassword: undefined }));
          }}
          error={errors.confirmPassword}
          disabled={submitting}
        />

        <Button type="submit" fullWidth loading={submitting}>
          Set password
        </Button>
      </form>
    </AuthCard>
  );
}
