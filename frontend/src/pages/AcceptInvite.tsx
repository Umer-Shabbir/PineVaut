import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useParams } from 'react-router';
import { AuthCard } from '@/components/AuthCard';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import { PasswordInput } from '@/components/PasswordInput';
import { PasswordStrength } from '@/components/PasswordStrength';
import { acceptInvite, getInvite, type InviteSubject } from '@/api/invites';
import { signIn } from '@/api/auth';
import { errorMessage } from '@/lib/errorMessage';
import './Auth.css';

interface FormErrors {
  password?: string;
  confirmPassword?: string;
}

/**
 * `/invite/:token` — where a new member (or one whose access was reset) chooses their own password
 * (ARCHITECTURE.md §5 "Invite links", Screens.md Screen 3a).
 *
 * *This is the screen that removes the premise Screen 3 was built to mitigate.* Screen 3 exists because a
 * member arrived holding a password somebody else had chosen and read out to them; it forces a change on
 * first use and refuses every other route until they do. That screen stays as the backstop, but nobody
 * should reach it any more — there is no spoken password to arrive with.
 *
 * Three states, and the middle one matters most: the link resolves (ask for a password), the link does not
 * (one plain sentence, deliberately the same one for a forged, spent, expired or unknown link — telling
 * them apart would make this page a way to probe who is in the household), or it worked and they are in.
 *
 * On success it signs them in with the password they just typed, because the alternative — "now go to the
 * log-in page" — asks somebody to type a brand-new password twice for no reason. The sign-in is the
 * ordinary credential endpoint, not a session the invite minted: an invite can set a password and nothing
 * else.
 */
export default function AcceptInvite() {
  const { token = '' } = useParams<{ token: string }>();

  const [subject, setSubject] = useState<InviteSubject | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'invalid'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const invite = await getInvite(token);
        if (cancelled) return;
        setSubject(invite);
        setLoadState('ready');
      } catch (err) {
        if (cancelled) return;
        setLoadError(errorMessage(err));
        setLoadState('invalid');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [token]);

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

    setSubmitting(true);
    try {
      await acceptInvite(token, password);
    } catch (err) {
      // The link is spent only when it succeeds, so a failure here leaves it usable and the member can
      // simply try again — which is why this returns to the form rather than to the dead end.
      setServerError(errorMessage(err));
      setSubmitting(false);
      return;
    }

    try {
      await signIn(subject?.email ?? '', password);
      // A full navigation rather than a client-side one: the session cookie has just changed, and every
      // cached read in the app is keyed to who is signed in (ARCHITECTURE.md §2 "How offline is done").
      window.location.assign('/files');
    } catch {
      // The password is set — that part worked — so this is not a failure of the invite. Send them to log
      // in with what they just chose rather than implying they have to start again.
      window.location.assign('/login');
    }
  }

  if (loadState === 'loading') return null;

  if (loadState === 'invalid') {
    return (
      <AuthCard
        title="This link doesn't work any more"
        description={loadError ?? 'Ask whoever set up your account for a fresh invite link.'}
      >
        <Button type="button" fullWidth variant="secondary" onClick={() => window.location.assign('/login')}>
          Go to log in
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Choose your password"
      description={`Welcome, ${subject?.displayName ?? 'there'}. Pick a password for ${subject?.email ?? 'your account'} and you're in — nobody else ever sees it.`}
    >
      <form className="pv-auth-form" onSubmit={handleSubmit} noValidate>
        {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

        <div className="pv-auth-form__field-group">
          <PasswordInput
            label="Password"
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
          label="Confirm password"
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
          Set password and continue
        </Button>
      </form>
    </AuthCard>
  );
}
