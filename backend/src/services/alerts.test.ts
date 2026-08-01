// Outgoing alert webhook (ARCHITECTURE.md §2, added 2026-07-31). Pure unit test — no database, no
// server, and no real network: `fetch` is mocked so the suite never depends on a real webhook target.
//
// What's worth testing: the no-op when unconfigured (this must never become a hard dependency), the
// request shape (Discord/Slack/ntfy all accept a bare POST with a text field), and that a failure —
// network or a non-2xx response — never throws, since none of today's callers can afford one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/config', () => ({ config: { alertWebhookUrl: undefined as string | undefined } }));

import { config } from '@/lib/config';
import { sendAlert } from '@/services/alerts';

describe('sendAlert', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    (config as { alertWebhookUrl?: string }).alertWebhookUrl = undefined;
  });

  it('does nothing when no webhook URL is configured', async () => {
    await sendAlert('warning', 'a Drive lost permission');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts a plain-text body Discord/Slack/ntfy can all read', async () => {
    (config as { alertWebhookUrl?: string }).alertWebhookUrl = 'https://example.invalid/webhook';
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    await sendAlert('critical', 'a chunk has no copy left anywhere');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://example.invalid/webhook');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body.text).toContain('a chunk has no copy left anywhere');
    expect(body.content).toBe(body.text);
    expect(body.text).toContain('PineVault');
  });

  it('never throws when the target responds with an error status', async () => {
    (config as { alertWebhookUrl?: string }).alertWebhookUrl = 'https://example.invalid/webhook';
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    await expect(sendAlert('info', 'informational')).resolves.toBeUndefined();
  });

  it('never throws when the network call itself rejects', async () => {
    (config as { alertWebhookUrl?: string }).alertWebhookUrl = 'https://example.invalid/webhook';
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(sendAlert('info', 'informational')).resolves.toBeUndefined();
  });

  it('never throws on an abort (timeout)', async () => {
    (config as { alertWebhookUrl?: string }).alertWebhookUrl = 'https://example.invalid/webhook';
    fetchMock.mockImplementation(() => {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      return Promise.reject(err);
    });
    await expect(sendAlert('warning', 'slow endpoint')).resolves.toBeUndefined();
  });
});
