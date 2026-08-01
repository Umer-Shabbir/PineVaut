// The member's own account (DESIGN.md §4.9).
//
// Everything a member could previously only get by asking the admin. Changing a password meant a reset,
// which issues an invite link and ends every session (ARCHITECTURE.md §5) — an extremely heavy answer to
// "I'd like a new password". Changing a display name was impossible. And there was no way at all to see
// where you were signed in, or to end a session on a device you no longer have.
//
// **Why sessions live here and not on anything under `/api/auth/admin/*`.** That whole path answers `404`
// (ARCHITECTURE.md §5), deliberately, after an audit — and its session endpoints take *another user's* id,
// which is a capability this product has no concept for. These routes take no user id at all: they are
// scoped to the session asking, by construction.
import { useCallback, useEffect, useState } from 'react';
import {
  changeOwnDisplayName,
  changeOwnPassword,
  listOwnSessions,
  revokeOtherOwnSessions,
  revokeOwnSession,
} from '@/api/me';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { PageHeader } from '@/components/PageHeader';
import { PasswordInput } from '@/components/PasswordInput';
import { PasswordStrength } from '@/components/PasswordStrength';
import { SkeletonBlock } from '@/components/Skeleton';
import { StatusPill } from '@/components/StatusPill';
import { errorMessage } from '@/lib/errorMessage';
import { formatDate } from '@/lib/format';
import { useAuthOutletContext } from '@/lib/authContext';
import { useToasts } from '@/lib/useToasts';
import { ToastStack } from '@/components/Toast';
import type { OwnSession } from '@/types/session';
import './Account.css';

/**
 * A user-agent string, said the way a person would recognise their own device.
 *
 * Deliberately crude and deliberately not a parser library: getting this exactly right is impossible (the
 * strings lie on purpose) and the job is only to help somebody tell "my laptop" from "something I don't
 * recognise". Anything unrecognised keeps its raw string rather than being called "Unknown", because the
 * raw string is more use than a shrug when the question is "was this me?".
 */
function describeDevice(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const browser =
    /Edg\//.test(userAgent) ? 'Edge'
    : /OPR\//.test(userAgent) ? 'Opera'
    : /Firefox\//.test(userAgent) ? 'Firefox'
    : /Chrome\//.test(userAgent) ? 'Chrome'
    : /Safari\//.test(userAgent) ? 'Safari'
    : null;
  const platform =
    /Windows/.test(userAgent) ? 'Windows'
    : /Android/.test(userAgent) ? 'Android'
    : /iPhone|iPad/.test(userAgent) ? 'iOS'
    : /Mac OS X/.test(userAgent) ? 'macOS'
    : /Linux/.test(userAgent) ? 'Linux'
    : null;
  if (browser && platform) return `${browser} on ${platform}`;
  if (browser) return browser;
  if (platform) return platform;
  return userAgent.slice(0, 60);
}

/** Reads the session list and reports what happened, without touching React state. See `refreshSessions`. */
async function fetchSessions(): Promise<{ sessions: OwnSession[]; error: string | null }> {
  try {
    return { sessions: await listOwnSessions(), error: null };
  } catch (err) {
    return { sessions: [], error: errorMessage(err) };
  }
}

export default function Account() {
  const { user, refreshUser } = useAuthOutletContext();
  const { toasts, showToast, dismissToast } = useToasts();

  const [displayName, setDisplayName] = useState(user.displayName);
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [sessions, setSessions] = useState<OwnSession[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmSignOutAll, setConfirmSignOutAll] = useState(false);

  /**
   * Three handlers re-read the session list after changing it — a password change ends the other sessions,
   * and so do the two sign-out buttons — so the read is shared. It is shared as a **plain fetch that returns
   * the outcome** rather than as a callback that sets state, because a callback that sets state cannot be
   * called from an effect without that being a synchronous state update inside it
   * (react-hooks/set-state-in-effect; `pages/Files.tsx` keeps its loaders shaped this way for the same
   * reason). Each caller applies the result itself, after its own await.
   */
  const refreshSessions = useCallback(async () => {
    const outcome = await fetchSessions();
    setSessions(outcome.sessions);
    setSessionsError(outcome.error);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const outcome = await fetchSessions();
      if (cancelled) return;
      setSessions(outcome.sessions);
      setSessionsError(outcome.error);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSaveName(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setNameError('Enter a name.');
      return;
    }
    if (trimmed === user.displayName) return;

    setSavingName(true);
    setNameError(null);
    try {
      await changeOwnDisplayName(trimmed);
      // The shell's identity block reads from the session, so it has to be re-read or the sidebar keeps
      // showing the old name until a reload.
      await refreshUser();
      showToast('Your name has been changed.');
    } catch (err) {
      setNameError(errorMessage(err));
    } finally {
      setSavingName(false);
    }
  }

  async function handleSavePassword(event: React.FormEvent) {
    event.preventDefault();
    if (newPassword.length < 8) {
      setPasswordError('Use at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Those two don't match.");
      return;
    }

    setSavingPassword(true);
    setPasswordError(null);
    try {
      await changeOwnPassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      // Changing a password ends the member's other sessions (ARCHITECTURE.md §5), so the list this page is
      // showing is stale the moment it succeeds — and saying so is half the reassurance.
      await refreshSessions();
      showToast('Password changed. Anywhere else you were signed in has been signed out.');
    } catch (err) {
      setPasswordError(errorMessage(err));
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleRevoke(session: OwnSession) {
    setRevoking(session.id);
    try {
      await revokeOwnSession(session.id);
      await refreshSessions();
      showToast('That session has been signed out.');
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setRevoking(null);
    }
  }

  async function handleRevokeOthers() {
    setConfirmSignOutAll(false);
    try {
      const ended = await revokeOtherOwnSessions();
      await refreshSessions();
      showToast(
        ended === 0
          ? 'You were only signed in here.'
          : `Signed out of ${ended} other ${ended === 1 ? 'place' : 'places'}.`,
      );
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    }
  }

  const otherSessionCount = (sessions ?? []).filter((s) => !s.current).length;

  return (
    <AppShell
      role={user.role}
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[{ id: null, label: 'Your account' }]}
      onNavigateBreadcrumb={() => {}}
      onUploadClick={() => {}}
      maintenanceMode={user.maintenanceMode}
    >
      <PageHeader title="Your account" description="Your name, your password, and where you're signed in." />

      <Card label="Who you are">
        <form className="pv-account__form" onSubmit={(e) => void handleSaveName(e)} noValidate>
          {nameError && <FormBanner tone="danger">{nameError}</FormBanner>}
          <Input
            label="Display name"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (nameError) setNameError(null);
            }}
            disabled={savingName}
            hint="What the household sees. It doesn't change how you sign in."
          />
          {/* Shown but not editable, and the sentence says why rather than leaving a greyed-out field to
              look like a bug: an email change needs a verification email this app cannot send. */}
          <Input
            label="Email"
            value={user.email}
            readOnly
            disabled
            hint="This is how you sign in. Ask the admin if it needs to change."
          />
          <div className="pv-account__actions">
            <Button type="submit" size="sm" loading={savingName} disabled={displayName.trim() === user.displayName}>
              Save name
            </Button>
          </div>
        </form>
      </Card>

      <Card label="Password">
        <form className="pv-account__form" onSubmit={(e) => void handleSavePassword(e)} noValidate>
          {passwordError && <FormBanner tone="danger">{passwordError}</FormBanner>}
          <PasswordInput
            label="Current password"
            value={currentPassword}
            onChange={(e) => {
              setCurrentPassword(e.target.value);
              if (passwordError) setPasswordError(null);
            }}
            autoComplete="current-password"
            disabled={savingPassword}
          />
          <PasswordInput
            label="New password"
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (passwordError) setPasswordError(null);
            }}
            autoComplete="new-password"
            disabled={savingPassword}
          />
          {newPassword.length > 0 && <PasswordStrength password={newPassword} />}
          <PasswordInput
            label="New password again"
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (passwordError) setPasswordError(null);
            }}
            autoComplete="new-password"
            disabled={savingPassword}
          />
          <p className="pv-account__note">
            Changing this also signs you out everywhere else, in case somebody else knew the old one.
          </p>
          <div className="pv-account__actions">
            <Button
              type="submit"
              size="sm"
              loading={savingPassword}
              disabled={!currentPassword || !newPassword || !confirmPassword}
            >
              Change password
            </Button>
          </div>
        </form>
      </Card>

      <Card
        label="Where you're signed in"
        aside={
          otherSessionCount > 0 ? (
            <Button variant="secondary" size="sm" onClick={() => setConfirmSignOutAll(true)}>
              Sign out everywhere else
            </Button>
          ) : undefined
        }
      >
        {sessionsError && <FormBanner tone="danger">{sessionsError}</FormBanner>}

        {sessions === null && !sessionsError && (
          <div className="pv-account__loading">
            <SkeletonBlock height="52px" radius="var(--radius-control)" />
            <SkeletonBlock height="52px" radius="var(--radius-control)" />
          </div>
        )}

        {sessions !== null && sessions.length > 0 && (
          <ul className="pv-account__sessions">
            {sessions.map((session) => (
              <li key={session.id} className="pv-account__session">
                <div className="pv-account__session-text">
                  <p className="pv-account__session-device">
                    {describeDevice(session.userAgent)}
                    {session.current && <StatusPill tone="success">This device</StatusPill>}
                  </p>
                  <p className="pv-account__session-meta">
                    {session.ipAddress ? `${session.ipAddress} · ` : ''}signed in {formatDate(session.createdAt)} ·
                    expires {formatDate(session.expiresAt)}
                  </p>
                </div>
                {!session.current && (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={revoking === session.id}
                    disabled={revoking !== null}
                    onClick={() => void handleRevoke(session)}
                  >
                    Sign out
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        <p className="pv-account__note">
          If you see somewhere you don't recognise, sign it out and change your password.
        </p>
      </Card>

      {/* A confirmation because it affects devices the member isn't holding, but not the danger-tinted one:
          nothing is destroyed and the remedy is to sign in again (DESIGN.md §5, "proportionate"). */}
      <ConfirmDialog
        open={confirmSignOutAll}
        title="Sign out everywhere else?"
        description={`This ends ${otherSessionCount} other ${otherSessionCount === 1 ? 'session' : 'sessions'}. You'll stay signed in here, and you can sign back in anywhere else with your password.`}
        confirmLabel="Sign out everywhere else"
        onConfirm={() => void handleRevokeOthers()}
        onCancel={() => setConfirmSignOutAll(false)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
