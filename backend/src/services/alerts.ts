// Outgoing alert webhook (`ALERT_WEBHOOK_URL`) — the notification channel Screens.md "Before you
// start" already commits this product to needing: "failure notices are in-app and persistent... email
// is excluded" (no SMTP, nothing this self-hosted app can send reliably). That covers a member finding
// out inside the app. It says nothing about an *admin* finding out when nobody is looking at the app at
// all — a lapsed Drive grant, a maintenance pipeline gone quiet, a job runner that failed to start are
// all things `ARCHITECTURE.md` already reports *inside* the product (the Overview banner, the maintenance
// report), but a household admin who isn't currently looking at the Overview never sees them.
//
// This is that channel: a plain `fetch` POST to a Discord/Slack/ntfy-compatible incoming webhook, no new
// dependency (AGENTS.md §3 — new dependencies need a go-ahead; a webhook POST is one `fetch` call, which
// every target here already accepts as a bare `{ "content": "..." }` or `{ "text": "..." }` body).
//
// **Never a required feature.** `ALERT_WEBHOOK_URL` unset means this is a no-op everywhere it's called —
// exactly the posture `settings.ts` and `config.ts` already take for optional operator config (Google
// OAuth, the cron secret): a server without it still runs, just without that one capability.
//
// **Never carries a secret, a token, a key, or a member's file name.** Every message here is built from
// the same kind of already-safe, already-worded sentence `maintenance_runs.summary` and
// `admin_audit_log.detail` are (golden rule §2 #5, §7). A delivery failure is logged and swallowed —
// this is a best-effort notification, not a dependency anything else in the app should fail over.
import { config } from '@/lib/config';
import { logger } from '@/lib/logger';

export type AlertSeverity = 'info' | 'warning' | 'critical';

/**
 * Sends one alert, best-effort. Never throws — a webhook target that is down, misconfigured, or
 * rate-limiting must not turn "the maintenance pipeline stalled" into "the maintenance pipeline stalled
 * *and* the request that reported it failed", since none of today's callers are HTTP handlers waiting on
 * this (they're all background/boot-time checks, called without awaiting where it would otherwise block
 * something else). A 5-second timeout keeps a slow or hanging endpoint from stalling boot or a
 * housekeeping pass.
 *
 * The body is deliberately the generic `{ text }` shape Slack, Discord (via its Slack-compatible
 * endpoint) and ntfy all accept without per-target formatting — this product has no way to know which of
 * the three an admin pointed it at, and inventing a richer payload per target is scope this task didn't
 * ask for.
 */
export async function sendAlert(severity: AlertSeverity, message: string): Promise<void> {
  const url = config.alertWebhookUrl;
  if (!url) return;

  const prefix = severity === 'critical' ? '🔴' : severity === 'warning' ? '🟡' : 'ℹ️';
  const text = `${prefix} PineVault: ${message}`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, content: text }),
        signal: controller.signal,
      });
      if (!res.ok) {
        logger.warn('Alert webhook responded with an error status', { status: res.status });
      }
    } finally {
      clearTimeout(timeout);
    }
  } catch (err) {
    logger.warn('Alert webhook delivery failed', { error: err instanceof Error ? err.message : String(err) });
  }
}
