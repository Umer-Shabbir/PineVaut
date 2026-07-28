// Covers the invite token (src/lib/inviteToken.ts, ARCHITECTURE.md §5 "Invite links").
//
// This is a credential for as long as it is unused, so it sits squarely in AGENTS.md §12's "where bugs are
// dangerous". Three properties do the work, and each is a way the link could otherwise be misused:
//
//   1. **Nothing in it is trusted before the signature is checked** — the payload is readable base64url, so
//      a forged one naming somebody else's user id must fail on the HMAC and not on anything downstream.
//   2. **It expires**, and expiry is reported distinctly from invalidity, because the service turns both
//      into the same sentence deliberately and would otherwise have nothing to distinguish for logging.
//   3. **The stored value is a hash of the nonce, not the token** — a leaked database row cannot be turned
//      back into a working link.
//
// A pure unit test: no database, no server (AGENTS.md §12).
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '@/lib/config';
import { hashInviteNonce, inviteUrl, mintInviteToken, verifyInviteToken } from '@/lib/inviteToken';

afterEach(() => {
  vi.useRealTimers();
});

function payloadOf(token: string): { userId: string; nonce: string; expiresAt: number } {
  return JSON.parse(Buffer.from(token.slice(0, token.lastIndexOf('.')), 'base64url').toString('utf8'));
}

describe('mintInviteToken', () => {
  it('mints a token that verifies back to the member it was minted for', () => {
    const invite = mintInviteToken('user-1');
    const verified = verifyInviteToken(invite.token);

    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.payload.userId).toBe('user-1');
  });

  it('returns the hash to store, and it is not the token', () => {
    const invite = mintInviteToken('user-1');

    expect(invite.nonceHash).toBe(hashInviteNonce(payloadOf(invite.token).nonce));
    expect(invite.token).not.toContain(invite.nonceHash);
    // The row keeps the hash; the link keeps the nonce. Both halves are needed, which is what makes a
    // database row alone useless for setting somebody's password.
    expect(invite.nonceHash).toHaveLength(64);
  });

  it('never mints the same token twice for the same member', () => {
    const first = mintInviteToken('user-1');
    const second = mintInviteToken('user-1');

    expect(first.token).not.toBe(second.token);
    expect(first.nonceHash).not.toBe(second.nonceHash);
  });

  it('expires seven days out, not ten minutes like an OAuth state', () => {
    const invite = mintInviteToken('user-1');
    const days = (invite.expiresAt.getTime() - Date.now()) / 86_400_000;

    // A consent state is used in the same sitting; an invite waits for somebody to read a message and find
    // a moment. Both are short-lived, for different values of short.
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });
});

describe('verifyInviteToken', () => {
  it('refuses a tampered payload', () => {
    const invite = mintInviteToken('user-1');
    const payload = payloadOf(invite.token);
    const forgedPayload = Buffer.from(JSON.stringify({ ...payload, userId: 'somebody-else' }), 'utf8').toString(
      'base64url',
    );
    const forged = `${forgedPayload}.${invite.token.slice(invite.token.lastIndexOf('.') + 1)}`;

    // The interesting forgery: the payload is plain readable base64url, so pointing it at another member is
    // trivial — and has to fail on the signature, before anything reads the id.
    expect(verifyInviteToken(forged)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('refuses a tampered signature', () => {
    const invite = mintInviteToken('user-1');
    expect(verifyInviteToken(`${invite.token}x`)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('refuses something that is not a token at all', () => {
    for (const junk of ['', '.', 'no-separator', 'a.b', '..']) {
      expect(verifyInviteToken(junk).ok).toBe(false);
    }
  });

  it('refuses a token signed with a different secret', () => {
    // Signed with the right shape and the wrong key — the case an attacker who has read the source but not
    // the environment is in.
    const payload = Buffer.from(JSON.stringify({ userId: 'user-1', nonce: 'n', expiresAt: Date.now() + 1000 })).toString(
      'base64url',
    );
    const wrongKey = createHmac('sha256', 'not-the-real-secret').update('pinevault:member-invite').digest();
    const signature = createHmac('sha256', wrongKey).update(payload).digest('base64url');

    expect(verifyInviteToken(`${payload}.${signature}`)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('reports an expired token as expired rather than invalid', () => {
    const invite = mintInviteToken('user-1');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(invite.expiresAt.getTime() + 1000));

    // Distinguished here even though `src/services/invites.ts` deliberately collapses both into one sentence
    // for the person holding the link: the distinction is real, and the layer that has it should keep it.
    expect(verifyInviteToken(invite.token)).toEqual({ ok: false, reason: 'expired' });
  });
});

describe('inviteUrl', () => {
  it('points at the frontend, which is the only origin that can render it', () => {
    const url = inviteUrl('token-value');
    expect(url.startsWith(config.frontendOrigin.replace(/\/$/, ''))).toBe(true);
    expect(url.endsWith('/invite/token-value')).toBe(true);
  });
});
