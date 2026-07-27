// @vitest-environment node
//
// The Drive-linking pop-up result arrives by postMessage, which any page holding a handle on this
// window can send. These cover the checks that stop a forged message from telling the admin a Drive
// joined the pool when it didn't (Agents.md §12 — cover the risky parts).
//
// Runs on the `node` environment rather than the project default (`jsdom`, vitest.config.ts):
// nothing here touches the DOM, and jsdom@29 can't load on Node < 20.19 — its
// html-encoding-sniffer dependency `require()`s an ES module. Any future *component* test will need
// that fixed (upgrade Node to >= 20.19, or downgrade jsdom).
import { describe, expect, it } from 'vitest';
import { ACCOUNT_LINK_MESSAGE_SOURCE } from '@/api/accounts';
import { readAccountLinkMessage } from '@/lib/accountLinkMessage';

const BACKEND = 'http://localhost:3000';

function message(data: unknown, origin = BACKEND) {
  return { origin, data };
}

describe('readAccountLinkMessage', () => {
  it('reads a success result and its account id', () => {
    const result = readAccountLinkMessage(
      message({ source: ACCOUNT_LINK_MESSAGE_SOURCE, outcome: 'success', accountId: 'acct-1' }),
      BACKEND,
    );
    expect(result).toEqual({ outcome: 'success', accountId: 'acct-1' });
  });

  it('reads a failure result', () => {
    const result = readAccountLinkMessage(
      message({ source: ACCOUNT_LINK_MESSAGE_SOURCE, outcome: 'declined' }),
      BACKEND,
    );
    expect(result).toEqual({ outcome: 'declined', accountId: null });
  });

  it('ignores a message from any other origin', () => {
    const forged = message({ source: ACCOUNT_LINK_MESSAGE_SOURCE, outcome: 'success', accountId: 'acct-1' }, 'https://evil.example');
    expect(readAccountLinkMessage(forged, BACKEND)).toBeNull();
  });

  it('ignores messages that are not ours, even from the right origin', () => {
    expect(readAccountLinkMessage(message({ outcome: 'success' }), BACKEND)).toBeNull();
    expect(readAccountLinkMessage(message({ source: 'something-else', outcome: 'success' }), BACKEND)).toBeNull();
    expect(readAccountLinkMessage(message('a string'), BACKEND)).toBeNull();
    expect(readAccountLinkMessage(message(null), BACKEND)).toBeNull();
  });

  it('falls back to error for an outcome it does not recognise, rather than waiting forever', () => {
    const result = readAccountLinkMessage(
      message({ source: ACCOUNT_LINK_MESSAGE_SOURCE, outcome: 'who-knows' }),
      BACKEND,
    );
    expect(result).toEqual({ outcome: 'error', accountId: null });
  });

  it('does not carry an account id on a failure', () => {
    const result = readAccountLinkMessage(
      message({ source: ACCOUNT_LINK_MESSAGE_SOURCE, outcome: 'error', accountId: 'acct-1' }),
      BACKEND,
    );
    expect(result).toEqual({ outcome: 'error', accountId: null });
  });
});
