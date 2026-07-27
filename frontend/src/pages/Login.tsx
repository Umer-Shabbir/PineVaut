import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { AuthCard } from '@/components/AuthCard';
import { Input } from '@/components/Input';
import { PasswordInput } from '@/components/PasswordInput';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import { AuthApiError, signIn } from '@/api/auth';
import { holdPendingPassword } from '@/lib/pendingCredential';
import './Auth.css';

interface FormState {
  email: string;
  password: string;
  rememberMe: boolean;
}

export default function Login() {
  const navigate = useNavigate();
  const [values, setValues] = useState<FormState>({
    email: '',
    password: '',
    rememberMe: false,
  });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  function updateField<K extends keyof FormState>(field: K, value: FormState[K]) {
    setValues((prev) => ({ ...prev, [field]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    if (!values.email.trim() || !values.password) {
      setFormError('Enter your email and password to continue.');
      return;
    }

    setSubmitting(true);
    try {
      await signIn(values.email.trim(), values.password, values.rememberMe);
      // Carried in memory for one navigation, in case this account still owes a password change
      // (Screens.md Screen 3) — see the note in lib/pendingCredential.ts on why it is held this way.
      holdPendingPassword(values.password);
      navigate('/files');
    } catch (err) {
      setFormError(err instanceof AuthApiError ? err.message : 'Something went wrong. Try again.');
      setSubmitting(false);
    }
  }

  return (
    <AuthCard
      title="Log in"
      description="Welcome back to your household's vault."
      footer={
        <p className="pv-auth-alt">
          New here? <Link to="/signup">Create an account</Link>
        </p>
      }
    >
      <form className="pv-auth-form" onSubmit={handleSubmit} noValidate>
        {formError && <FormBanner tone="danger">{formError}</FormBanner>}

        <Input
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          value={values.email}
          onChange={(e) => updateField('email', e.target.value)}
          disabled={submitting}
        />

        <PasswordInput
          label="Password"
          name="password"
          autoComplete="current-password"
          value={values.password}
          onChange={(e) => updateField('password', e.target.value)}
          disabled={submitting}
        />

        <div className="pv-auth-remember">
          <label className="pv-auth-checkbox">
            <input
              type="checkbox"
              checked={values.rememberMe}
              onChange={(e) => updateField('rememberMe', e.target.checked)}
              disabled={submitting}
            />
            Remember me
          </label>
        </div>

        <Button type="submit" fullWidth loading={submitting}>
          Log in
        </Button>
      </form>
    </AuthCard>
  );
}
