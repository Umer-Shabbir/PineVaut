// The last step of the Drive-linking return leg (ARCHITECTURE.md §5, Screens.md Screen 11).
//
// Google redirects the popup here — to the backend origin, not the app's — so the outcome has to
// cross back to the admin's tab. This renders a minimal page that hands the result to the opener
// via postMessage, addressed explicitly to FRONTEND_ORIGIN, and closes itself. It is the one place
// the backend emits HTML; everything else is JSON.
//
// The payload carries an outcome code and, on success, the new account's id — never a token, an
// email address, or anything else Google returned (AGENTS.md §2 #3, #5).
import type { Response } from 'express';
import { config } from '@/lib/config';
import type { LinkOutcome } from '@/services/accountLinks';

/** Marks our own messages so the listener ignores anything else posted at the window. */
export const BRIDGE_MESSAGE_SOURCE = 'pinevault-account-link';

export function renderOAuthBridge(res: Response, result: LinkOutcome): void {
  const payload = JSON.stringify({ source: BRIDGE_MESSAGE_SOURCE, ...result });

  res
    .status(200)
    .type('html')
    .setHeader('Cache-Control', 'no-store')
    .send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>PineVault</title></head>
<body style="font: 400 14px/1.55 system-ui, -apple-system, 'Segoe UI', sans-serif; margin: 24px">
<p>Finishing up — you can close this window.</p>
<script>
  var payload = ${escapeForScript(payload)};
  var target = ${escapeForScript(JSON.stringify(config.frontendOrigin))};
  try {
    if (window.opener) window.opener.postMessage(payload, target);
  } catch (err) {
    // Opener gone (admin closed the tab): the message is lost and the page below stands in.
  }
  window.close();
</script>
</body>
</html>`);
}

/**
 * JSON is almost valid JS, but `</script>` inside a string literal would end the block early.
 * Escaping `<` closes that off; the values are our own enums plus a uuid, but this must not depend
 * on that staying true.
 */
function escapeForScript(json: string): string {
  return json.replace(/</g, '\\u003c');
}
