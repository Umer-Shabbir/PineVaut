import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { AuthCard } from '@/components/AuthCard';
import { Input } from '@/components/Input';
import { PasswordInput } from '@/components/PasswordInput';
import { PasswordStrength } from '@/components/PasswordStrength';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import { AuthApiError, signUp } from '@/api/auth';
import './Auth.css';

interface FormState {
  displayName: string;
  email: string;
  password: string;
  confirmPassword: string;
}

interface FormErrors {
  displayName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validate(values: FormState): FormErrors {
  const errors: FormErrors = {};

  if (!values.displayName.trim()) {
    errors.displayName = 'Enter your name.';
  }

  if (!values.email.trim()) {
    errors.email = 'Enter your email.';
  } else if (!EMAIL_PATTERN.test(values.email.trim())) {
    errors.email = 'Enter a valid email address.';
  }

  if (!values.password) {
    errors.password = 'Choose a password.';
  } else if (values.password.length < 8) {
    errors.password = 'Use at least 8 characters.';
  }

  if (!values.confirmPassword) {
    errors.confirmPassword = 'Confirm your password.';
  } else if (values.confirmPassword !== values.password) {
    errors.confirmPassword = 'Passwords do not match.';
  }

  return errors;
}

export default function Signup() {
  const navigate = useNavigate();
  const [values, setValues] = useState<FormState>({
    displayName: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  function updateField(field: keyof FormState, value: string) {
    setValues((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const nextErrors = validate(values);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      await signUp(values.displayName.trim(), values.email.trim(), values.password);
      navigate('/files');
    } catch (err) {
      setServerError(err instanceof AuthApiError ? err.message : 'Something went wrong. Try again.');
      setSubmitting(false);
    }
  }

  // The description used to say "storing and sharing files with your household", which was wrong twice
  // over: PineVault has no sharing, public links or comments (Screens.md universal rules), and each
  // member's files are private to them (DESIGN.md §2). Reworded alongside Screen 1 when that prompt was
  // reconciled to the seeded-admin decision — this page creates a member, never an administrator.
  return (
    <AuthCard
      title="Create your account"
      description="Set up your PineVault login to store your own files in the household's vault, within the allowance you're given."
      footer={
        <p className="pv-auth-alt">
          Already have an account? <Link to="/login">Log in</Link>
        </p>
      }
    >
      <form className="pv-auth-form" onSubmit={handleSubmit} noValidate>
        {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

        <Input
          label="Display name"
          name="displayName"
          autoComplete="name"
          value={values.displayName}
          onChange={(e) => updateField('displayName', e.target.value)}
          error={errors.displayName}
          disabled={submitting}
        />

        <Input
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          value={values.email}
          onChange={(e) => updateField('email', e.target.value)}
          error={errors.email}
          disabled={submitting}
        />

        <div className="pv-auth-form__field-group">
          <PasswordInput
            label="Password"
            name="password"
            autoComplete="new-password"
            value={values.password}
            onChange={(e) => updateField('password', e.target.value)}
            error={errors.password}
            disabled={submitting}
          />
          <PasswordStrength password={values.password} />
        </div>

        <PasswordInput
          label="Confirm password"
          name="confirmPassword"
          autoComplete="new-password"
          value={values.confirmPassword}
          onChange={(e) => updateField('confirmPassword', e.target.value)}
          error={errors.confirmPassword}
          disabled={submitting}
        />

        <Button type="submit" fullWidth loading={submitting}>
          Create account
        </Button>
      </form>
    </AuthCard>
  );
}
