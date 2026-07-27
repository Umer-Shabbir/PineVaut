// Covers the only thing standing between the Drive-linking return leg and a forged callback
// (AGENTS.md §12 — test the risky parts; ARCHITECTURE.md §5). A state token that verified when it
// shouldn't would let someone else's Drive be attached to the pool.
import { describe, expect, it, vi } from 'vitest';
import { signLinkState, verifyLinkState } from '@/lib/oauthState';

const INPUT = { adminUserId: 'admin-1', ownerUserId: 'member-2' };

describe('link state signing', () => {
  it('round-trips the admin and owner it was minted for', () => {
    const result = verifyLinkState(signLinkState(INPUT));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.adminUserId).toBe('admin-1');
    expect(result.state.ownerUserId).toBe('member-2');
  });

  it('rejects a tampered payload', () => {
    const token = signLinkState(INPUT);
    const [payload, signature] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ adminUserId: 'attacker', ownerUserId: 'member-2', expiresAt: Date.now() + 60_000 }),
      'utf8',
    ).toString('base64url');
    expect(payload).not.toBe(forged);
    expect(verifyLinkState(`${forged}.${signature}`)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects a tampered signature', () => {
    const token = signLinkState(INPUT);
    expect(verifyLinkState(`${token}x`)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects a token with no signature at all', () => {
    expect(verifyLinkState('not-a-token')).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyLinkState('')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('reports expiry separately, so the UI can say "start again" rather than "something broke"', () => {
    const token = signLinkState(INPUT);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      expect(verifyLinkState(token)).toEqual({ ok: false, reason: 'expired' });
    } finally {
      vi.useRealTimers();
    }
  });
});
