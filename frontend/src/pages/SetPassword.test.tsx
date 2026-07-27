// Covers Screens.md Screen 3 — the screen a member meets the first time they log in with a password an
// admin handed them in person. Paired with App.test.tsx, which covers the gate that puts them here.
//
// The part worth testing hardest is the handoff. Screen 3 specifies exactly two fields, but the only
// supported way to set your own password needs the current one too, so the password typed at log in is
// carried one navigation in a module variable (`lib/pendingCredential.ts`) — never storage, never a URL,
// never React state. Two things must hold: it is used and forgotten, and losing it (a reload) fails
// closed to "log in again" rather than to a broken form.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const changeOwnPassword = vi.fn<(current: string, next: string) => Promise<void>>();
const signOut = vi.fn(async () => {});

vi.mock('@/api/me', () => ({ changeOwnPassword, getMe: vi.fn() }));
vi.mock('@/api/auth', () => ({ signOut, AuthApiError: class extends Error {} }));

const SetPassword = (await import('@/pages/SetPassword')).default;
const { dropPendingPassword, holdPendingPassword } = await import('@/lib/pendingCredential');

const TEMP_PASSWORD = 'the-one-the-admin-read-out';
const CHOSEN = 'a-password-of-my-own';

function renderScreen() {
  const onDone = vi.fn();
  render(<SetPassword displayName="Rin" onDone={onDone} />);
  return { onDone };
}

function fill(password: string, confirmation = password) {
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: confirmation } });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Set password' }));
}

beforeEach(() => {
  changeOwnPassword.mockReset();
  changeOwnPassword.mockResolvedValue(undefined);
  signOut.mockClear();
  dropPendingPassword();
});

describe('what the screen says', () => {
  it('reads as finishing setup rather than as a refusal', () => {
    renderScreen();

    expect(screen.getByText('Choose your own password')).toBeTruthy();
    // Screen 3's tone, and their name, because this is their account being made ready.
    expect(screen.getByText(/Your account is ready, Rin/)).toBeTruthy();
    expect(screen.getByText(/set by your household's admin/)).toBeTruthy();
  });

  it('asks for exactly the two fields Screen 3 specifies', () => {
    renderScreen();

    expect(screen.getByLabelText('New password')).toBeTruthy();
    expect(screen.getByLabelText('Confirm new password')).toBeTruthy();
    // Not a third one for the current password — that is what the handoff exists to avoid.
    expect(screen.queryByLabelText(/[Cc]urrent password/)).toBeNull();
  });
});

describe('validation, before anything is sent', () => {
  it('refuses an empty password', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    renderScreen();

    submit();

    await waitFor(() => expect(screen.getByText('Choose a password.')).toBeTruthy());
    expect(changeOwnPassword).not.toHaveBeenCalled();
  });

  it('refuses a password shorter than the server would accept', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    renderScreen();

    fill('short');
    submit();

    await waitFor(() => expect(screen.getByText('Use at least 8 characters.')).toBeTruthy());
    expect(changeOwnPassword).not.toHaveBeenCalled();
  });

  it('refuses a confirmation that does not match', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    renderScreen();

    fill(CHOSEN, 'something-else-entirely');
    submit();

    await waitFor(() => expect(screen.getByText('Passwords do not match.')).toBeTruthy());
    expect(changeOwnPassword).not.toHaveBeenCalled();
  });

  it('does not spend the handed-over password on a form that failed validation', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    renderScreen();

    fill('short');
    submit();
    await waitFor(() => expect(screen.getByText('Use at least 8 characters.')).toBeTruthy());

    // Still there for the corrected attempt — taking it on a rejected submit would strand the member on
    // the relogin screen for a typo.
    fill(CHOSEN);
    submit();
    await waitFor(() => expect(changeOwnPassword).toHaveBeenCalledWith(TEMP_PASSWORD, CHOSEN));
  });
});

describe('setting the password', () => {
  it('sends the handed-over password with the new one, then lifts the gate', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    const { onDone } = renderScreen();

    fill(CHOSEN);
    submit();

    await waitFor(() => expect(changeOwnPassword).toHaveBeenCalledWith(TEMP_PASSWORD, CHOSEN));
    // `onDone` re-reads the profile, which is what actually clears the gate in App.tsx.
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('never puts the handed-over password in the page', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    renderScreen();

    fill(CHOSEN);
    submit();
    await waitFor(() => expect(changeOwnPassword).toHaveBeenCalled());

    // AGENTS.md §2 #5 in the browser. The temporary password has no field of its own and must never
    // acquire one: it goes from the module variable straight into the request. Finding it in the
    // serialized DOM would mean it had been rendered into a hidden input or an attribute somewhere.
    expect(document.body.innerHTML).not.toContain(TEMP_PASSWORD);

    // The *new* password is deliberately not asserted against. It lives in its own `type="password"`
    // input's value, which is where every password field in every browser keeps what is being typed —
    // masked on screen, present in the DOM. Requiring otherwise would be asserting a false property.
    expect(screen.getByLabelText<HTMLInputElement>('New password').value).toBe(CHOSEN);
  });

  it('keeps the gate up and explains itself when the server refuses', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    changeOwnPassword.mockRejectedValue(new Error('That current password is not right.'));
    const { onDone } = renderScreen();

    fill(CHOSEN);
    submit();

    await waitFor(() => expect(screen.getByText('That current password is not right.')).toBeTruthy());
    // The gate must not lift on a password the server never accepted.
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('when the handed-over password is gone', () => {
  it('asks the member to log in again rather than failing at them', async () => {
    // No `holdPendingPassword` — this is what a page reload looks like, since the value lives only in a
    // module variable on purpose.
    renderScreen();

    fill(CHOSEN);
    submit();

    await waitFor(() => expect(screen.getByText('Log in once more')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Back to log in' })).toBeTruthy();
    // Nothing was attempted with a missing credential.
    expect(changeOwnPassword).not.toHaveBeenCalled();
  });

  it('is what a second submit gets, because the handoff is single-use', async () => {
    holdPendingPassword(TEMP_PASSWORD);
    changeOwnPassword.mockRejectedValue(new Error('Something went wrong on our end.'));
    renderScreen();

    fill(CHOSEN);
    submit();
    await waitFor(() => expect(changeOwnPassword).toHaveBeenCalledTimes(1));

    // The first attempt consumed it. Retrying can't silently reuse a password it no longer holds, so the
    // member is sent back to log in — the honest outcome rather than a second failing call.
    submit();
    await waitFor(() => expect(screen.getByText('Log in once more')).toBeTruthy());
    expect(changeOwnPassword).toHaveBeenCalledTimes(1);
  });
});
