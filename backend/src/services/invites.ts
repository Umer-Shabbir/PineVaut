// Issuing and accepting member invites (ARCHITECTURE.md §5 "Invite links", Screens.md Screen 13/14).
//
// Two sides of one handover:
//
//   * **Issue** — admin-only, called when a member is created and when their access is reset. Puts the
//     member's account beyond use (a random password nobody is ever shown), arms `must_change_password`,
//     ends any session they had, and returns a single-use link.
//   * **Accept** — no session at all, because the person accepting has no way to get one. The link is the
//     credential, and it buys exactly one thing: setting this member's password, once.
//
// The rule that shapes the accept side: **it must never say more than the person already knows.** A wrong
// or spent link cannot be told apart from one for a member who does not exist, and the accept response
// carries only the display name and email of the member it is for — which is the household member
// standing there reading it, not a directory (AGENTS.md §2 #4's information-disclosure half).
import { eq } from 'drizzle-orm';
import { auth } from '@/auth';
import { db } from '@/db';
import { user, users } from '@/db/schema';
import { BadRequestError, NotFoundError } from '@/lib/errors';
import { generateTempPassword } from '@/lib/generatePassword';
import { hashInviteNonce, inviteUrl, mintInviteToken, verifyInviteToken } from '@/lib/inviteToken';

export interface IssuedInvite {
  /** The whole link, ready to be copied. The admin hands this over by any channel they trust. */
  url: string;
  expiresAt: string;
}

/**
 * Mints a link for a member and invalidates whatever they had before.
 *
 * The password is replaced with fresh randomness that **is never returned, logged or stored readably**.
 * That is what makes this a reset rather than an addition: the point of re-issuing is that the previous
 * way in stops working, and a "reset" that leaves the old password valid until the link is used would be
 * exactly the failure an admin is usually resetting *because* of.
 *
 * `must_change_password` stays as the backstop it always was. Nobody can log in as this member — nobody
 * knows the password — but if a session somehow survives (the revoke below is best-effort against
 * Better Auth's API, not a statement in our transaction), the middleware gate still refuses every route
 * (src/auth/middleware.ts).
 */
export async function issueInvite(headers: Headers, userId: string): Promise<IssuedInvite> {
  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  if (!target) throw new NotFoundError('That member no longer exists.');

  // Randomness nobody sees, so the account has no usable password until the link is accepted.
  await auth.api.setUserPassword({ headers, body: { userId, newPassword: generateTempPassword() } });

  const invite = mintInviteToken(userId);
  await db
    .update(users)
    .set({
      mustChangePassword: true,
      inviteTokenHash: invite.nonceHash,
      inviteExpiresAt: invite.expiresAt,
    })
    .where(eq(users.id, userId));

  // Any session they already had has to end: an admin resetting access usually means something is wrong
  // with the account, and changing the credential alone leaves whoever prompted it exactly where they
  // were. Logged and swallowed rather than fatal — the gate above is up either way, and the admin is
  // standing there with a link to hand over.
  try {
    await auth.api.revokeUserSessions({ headers, body: { userId } });
  } catch (err) {
    console.error('Could not revoke sessions while issuing an invite:', err instanceof Error ? err.message : err);
  }

  return { url: inviteUrl(invite.token), expiresAt: invite.expiresAt.toISOString() };
}

export interface InviteSubject {
  displayName: string;
  email: string;
  expiresAt: string;
}

/**
 * Resolves a link to the member it is for — what the accept screen renders before asking for a password.
 *
 * Every failure is the same `BadRequestError` with the same sentence. A forged signature, an expired
 * token, a link that has already been used and one naming a member who has since been removed are four
 * different facts, and telling them apart would make this endpoint a probe: it is reachable with no
 * session at all (ARCHITECTURE.md §8), so "this member exists but the link is spent" is a sentence it
 * must not be able to say.
 */
export async function describeInvite(token: string): Promise<InviteSubject> {
  const { userId, expiresAt } = await resolveInvite(token);

  const [row] = await db
    .select({ displayName: user.name, email: user.email })
    .from(users)
    .innerJoin(user, eq(user.id, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) throw invalidInvite();

  return { ...row, expiresAt: expiresAt.toISOString() };
}

/**
 * Spends the link: sets this member's own password and lifts the gate.
 *
 * **Why this does not go through `auth.api.setUserPassword` or `changePassword`.** The first is the admin
 * plugin's and requires an admin session; the second requires the *current* password, and the whole point
 * of an invite is that nobody knows one. So it takes the same path Better Auth's own `/reset-password`
 * endpoint takes — hash with the configured hasher, then `internalAdapter.updatePassword`, creating the
 * credential account if there isn't one — verified against the installed better-auth@1.6.25 source
 * (`dist/api/routes/password.mjs`, `dist/db/internal-adapter.mjs`, `dist/context/create-context.mjs`)
 * rather than assumed (AGENTS.md §11). Going through `context.password.hash` is what keeps argon2 and the
 * password format owned by one place (src/auth/index.ts), which is the property ARCHITECTURE.md §5 asks
 * for and the reason this doesn't write a hash of its own.
 *
 * The invite columns are cleared in the same statement that lifts `must_change_password`, so a link is
 * spent exactly when it succeeds — a failure part-way leaves it usable, which is the right direction.
 */
export async function acceptInvite(token: string, newPassword: string): Promise<void> {
  const { userId } = await resolveInvite(token);

  const context = await auth.$context;
  const hashed = await context.password.hash(newPassword);
  const accounts = await context.internalAdapter.findAccounts(userId);
  if (accounts.some((entry) => entry.providerId === 'credential')) {
    await context.internalAdapter.updatePassword(userId, hashed);
  } else {
    await context.internalAdapter.createAccount({
      userId,
      providerId: 'credential',
      accountId: userId,
      password: hashed,
    });
  }

  await db
    .update(users)
    .set({ mustChangePassword: false, inviteTokenHash: null, inviteExpiresAt: null })
    .where(eq(users.id, userId));

  // Nothing should be signed in as this member, but if anything is, a fresh password is the moment to end
  // it — the same reasoning as Screen 3's own change (ARCHITECTURE.md §5: the previous credential may have
  // been seen by somebody).
  try {
    // `deleteUserSessions(userId)`, not `deleteSessions` — the latter takes session *tokens*, which is
    // exactly the kind of thing that would have silently done nothing (checked against the installed
    // source, `dist/db/internal-adapter.mjs`).
    await context.internalAdapter.deleteUserSessions(userId);
  } catch (err) {
    console.error('Could not clear sessions after an invite was accepted:', err instanceof Error ? err.message : err);
  }
}

/**
 * Signature, expiry, and the stored hash — all three, in that order.
 *
 * The stored-hash comparison is what makes a link single-use and re-issuable, and it is the half a
 * signature alone cannot give: a signed token stays valid until it expires no matter what has happened
 * since. Compared as hex strings of a hash, so there is no secret to leak by timing here — the nonce is
 * 256 bits of randomness and an attacker who could guess it would not need a timing side channel.
 */
async function resolveInvite(token: string): Promise<{ userId: string; expiresAt: Date }> {
  const verified = verifyInviteToken(token);
  if (!verified.ok) throw invalidInvite();

  const [row] = await db
    .select({ inviteTokenHash: users.inviteTokenHash, inviteExpiresAt: users.inviteExpiresAt })
    .from(users)
    .where(eq(users.id, verified.payload.userId))
    .limit(1);

  if (!row?.inviteTokenHash || row.inviteTokenHash !== hashInviteNonce(verified.payload.nonce)) {
    throw invalidInvite();
  }
  if (row.inviteExpiresAt && row.inviteExpiresAt.getTime() <= Date.now()) throw invalidInvite();

  return { userId: verified.payload.userId, expiresAt: row.inviteExpiresAt ?? new Date(verified.payload.expiresAt) };
}

/** One sentence for every way a link can fail — see the note on {@link describeInvite}. */
function invalidInvite(): BadRequestError {
  return new BadRequestError(
    'This invite link is not valid any more. It may have been used already, or replaced by a newer one — ' +
      'ask whoever set up your account for a fresh link.',
  );
}
