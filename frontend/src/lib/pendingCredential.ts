// A one-use handoff for the password someone just typed at the log-in form.
//
// Screens.md Screen 3 asks for exactly two fields — the new password and its confirmation — but the
// only supported way to set a password for yourself needs the current one as well
// (backend/src/services/users.ts). The member typed it seconds ago, so the browser can carry it the one
// step from Log in to Choose your own password and the screen keeps the shape it is supposed to have.
//
// Deliberately a module variable and nothing else: never localStorage, never sessionStorage, never a
// URL, never React state that could end up in a devtools snapshot of a serialized tree. It lives for
// one navigation, is handed over exactly once, and is dropped on the way out. A reload loses it, which
// is the right outcome — the member logs in again rather than the app keeping a password around to
// survive one.
let pending: string | null = null;

export function holdPendingPassword(password: string): void {
  pending = password;
}

/** Returns it and forgets it. A second call gets null. */
export function takePendingPassword(): string | null {
  const value = pending;
  pending = null;
  return value;
}

export function dropPendingPassword(): void {
  pending = null;
}
