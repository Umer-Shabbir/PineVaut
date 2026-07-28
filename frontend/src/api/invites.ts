// /api/invites/* (ARCHITECTURE.md §5 "Invite links", §8) — the one route group reached with no session,
// because the person using it does not have one yet and has no password to get one with.
//
// The token in the path *is* the credential, so it is never put anywhere it would outlive the page: it comes
// from the URL, is used, and is not stored (the accept page reads it from the route and nothing else).
import { api } from '@/api/client';

export interface InviteSubject {
  displayName: string;
  email: string;
  expiresAt: string;
}

export function getInvite(token: string): Promise<InviteSubject> {
  return api.get<{ invite: InviteSubject }>(`/invites/${token}`).then((res) => res.invite);
}

/**
 * Spends the link. Deliberately does not sign anybody in — the server answers `204` and the caller signs in
 * through the ordinary credential endpoint with the password just chosen, so there is only ever one way into
 * an authenticated state.
 */
export function acceptInvite(token: string, password: string): Promise<void> {
  return api.post(`/invites/${token}`, { password });
}
