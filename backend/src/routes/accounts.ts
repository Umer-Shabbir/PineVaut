// /api/accounts/* — the pooled Google Drives: linking, health, capacity (ARCHITECTURE.md §8).
// Admin-only throughout; no route in this file is ever reachable by a member (AGENTS.md §2 #11).
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireSession, resolveAppUser } from '@/auth/middleware';
import { renderOAuthBridge } from '@/lib/oauthBridge';
import * as accountsService from '@/services/accounts';
import * as accountLinks from '@/services/accountLinks';
import * as storage from '@/services/storage';

export const accountsRouter = Router();

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

/**
 * Google's consent return leg (ARCHITECTURE.md §5). Registered *above* the blanket
 * requireSession/requireAdmin below, on purpose: this is a top-level browser navigation into a
 * popup, so it has to answer with the bridge page in every case — a JSON 401 from middleware would
 * leave the admin staring at raw error text. It authorizes inline instead, and reports every
 * failure as an outcome code. Don't move it below the `router.use` line.
 *
 * The session cookie rides along because it's SameSite=Lax and this is a top-level GET; the signed
 * `state` parameter is what actually ties this request to the link the admin started.
 */
accountsRouter.get('/oauth/callback', async (req, res) => {
  try {
    const admin = await resolveAppUser(req);
    if (admin?.role !== 'admin') {
      renderOAuthBridge(res, { outcome: 'error' });
      return;
    }
    const params = callbackQuerySchema.parse(req.query);
    renderOAuthBridge(res, await accountLinks.completeAccountLink(admin.id, params));
  } catch (err) {
    // Safe to log: src/drive/client.ts converts every googleapis failure into an UpstreamError
    // before it can get here, so no error carrying a token reaches this line (AGENTS.md §2 #5).
    console.error('Account link callback failed:', err instanceof Error ? err.message : 'unknown error');
    renderOAuthBridge(res, { outcome: 'error' });
  }
});

accountsRouter.use(requireSession, requireAdmin);

// ARCHITECTURE.md §4 stores 'revoked'; the frontend's PoolAccount status (frontend/src/types/accounts.ts)
// says 'expired'. `leaving` needs no translation — it means the same thing on both sides.
function toStatusDto(
  status: 'active' | 'revoked' | 'error' | 'leaving',
): 'active' | 'expired' | 'error' | 'leaving' {
  return status === 'revoked' ? 'expired' : status;
}

function toDto(account: Awaited<ReturnType<typeof accountsService.getAccount>>) {
  return {
    id: account.id,
    googleEmail: account.googleEmail,
    ownerName: account.ownerName,
    ownerUserId: account.ownerUserId,
    totalBytes: account.totalBytes,
    usedBytes: account.usedBytes,
    status: toStatusDto(account.status),
    linkedAt: account.linkedAt.toISOString(),
    filesWithCopyHere: account.filesWithCopyHere,
    // What PineVault holds here, which is what Screen 12's "has to be rebuilt elsewhere" refers to.
    // Not `usedBytes` — that includes the owner's own Drive files (src/services/accounts.ts).
    storedBytes: account.storedBytes,
  };
}

accountsRouter.get('/', async (_req, res, next) => {
  try {
    const rows = await accountsService.listAccounts();
    res.json({ accounts: rows.map(toDto) });
  } catch (err) {
    next(err);
  }
});

/**
 * The pool's redundancy state for the admin overview (Screens.md Screen 9). Everything else that
 * screen needs it already gets from `GET /` and `GET /api/members`; this is the one figure neither can
 * derive, because under-replication is a property of chunks rather than of accounts.
 *
 * **Must stay above `GET /:id`.** Express matches in registration order, so declared after it this
 * path would be read as an account id and rejected as a malformed uuid.
 */
accountsRouter.get('/pool-health', async (_req, res, next) => {
  try {
    res.json(await storage.countRedundancyGaps());
  } catch (err) {
    next(err);
  }
});

const startLinkSchema = z.object({ ownerUserId: z.string().min(1) });

// Step two of the wizard (Screens.md Screen 11): returns the URL the Drive's owner completes at
// Google, plus the origin the popup's result will be posted from. No token is involved on this side.
accountsRouter.post('/link/start', async (req, res, next) => {
  try {
    const { ownerUserId } = startLinkSchema.parse(req.body);
    res.json(await accountLinks.startAccountLink(req.authUser!.id, ownerUserId));
  } catch (err) {
    next(err);
  }
});

const idParamSchema = z.object({ id: z.uuid() });

accountsRouter.get('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const account = await accountsService.getAccount(id);
    res.json({ account: toDto(account) });
  } catch (err) {
    next(err);
  }
});

/**
 * Screen 12's destructive action. Two honest answers rather than one: a Drive holding nothing is gone
 * by the time this responds (`204`), while one holding copies has to have them re-replicated first,
 * so this reports `202` and the account stays listed until the queue finishes (§8, golden rule §2 #7).
 * A pool that couldn't rebuild them refuses — the service raises a `ConflictError` naming the cause.
 */
accountsRouter.delete('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const outcome = await accountsService.beginAccountRemoval(id);
    if (outcome.status === 'removed') {
      res.status(204).end();
      return;
    }
    res.status(202).json(outcome);
  } catch (err) {
    next(err);
  }
});

/**
 * Re-consent for a Drive already in the pool (Screens.md Screen 10 "Renew permission"). Symmetrical
 * with `POST /link/start`: it returns the URL the Drive's owner completes at Google plus the origin the
 * result will be posted back from, and the outcome arrives through the same pop-up bridge. The
 * difference is entirely on the return leg, which updates the existing row (§5).
 */
accountsRouter.post('/:id/renew', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    res.json(await accountLinks.startAccountRenewal(req.authUser!.id, id));
  } catch (err) {
    next(err);
  }
});
