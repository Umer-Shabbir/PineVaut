// /api/accounts/* — the pooled Google Drives: linking, health, capacity (ARCHITECTURE.md §8).
// Admin-only throughout; no route in this file is ever reachable by a member (AGENTS.md §2 #11).
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireSession, resolveAppUser } from '@/auth/middleware';
import { renderOAuthBridge } from '@/lib/oauthBridge';
import * as accountsService from '@/services/accounts';
import * as accountLinks from '@/services/accountLinks';
import { recordAdminAction } from '@/services/audit';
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
    const outcome = await accountLinks.completeAccountLink(admin.id, params);

    // Recorded here rather than in the service, because this is the one place that knows *which admin* the
    // consent belonged to and whether it was an add or a renewal — and because a failed consent is not an
    // admin action, so only the successful branch writes a row (`src/services/audit.ts`).
    if (outcome.outcome === 'success') {
      const account = await accountsService.getAccount(outcome.accountId);
      await recordAdminAction(admin, {
        action: outcome.renewed ? 'drive.renewed' : 'drive.linked',
        subject: account.googleEmail,
        detail: `Contributing ${account.totalBytes} bytes of capacity, owned by ${account.ownerName}.`,
      });
    }

    renderOAuthBridge(res, outcome);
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
    /**
     * Paused travels **beside** the status rather than inside it, exactly as it does in the database
     * (§4 `google_accounts.paused_at`). The card can then say both things when both are true — a Drive whose
     * permission has lapsed *and* which an admin had paused is two facts, and collapsing them into one pill
     * would lose whichever the admin needs.
     */
    pausedAt: account.pausedAt?.toISOString() ?? null,
    /** Null when this Drive follows the household headroom setting rather than carrying its own. */
    reserveBytes: account.reserveBytes,
    linkedAt: account.linkedAt.toISOString(),
    /** Null when this Drive has no planned end of life (ARCHITECTURE.md §7 "Drive lifecycle"). */
    eolAt: account.eolAt?.toISOString() ?? null,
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

/**
 * The three facts the admin overview cannot derive from the account list and the roster: the allocation
 * guardrail, the pool's headroom, and whether the pool's grants look like a consent screen still in
 * *Testing* (`src/services/accounts.ts`).
 *
 * **Must stay above `GET /:id`**, the same Express ordering constraint `pool-health` carries.
 *
 * A new route rather than a wider `pool-health`: that endpoint's two counts are documented in §8 and read by
 * the same screen, and changing a contract that is working buys nothing.
 */
accountsRouter.get('/pool-report', async (_req, res, next) => {
  try {
    res.json(await accountsService.getPoolReport());
  } catch (err) {
    next(err);
  }
});

/**
 * Evens out how full the pooled Drives are (ARCHITECTURE.md §7 "rebalancing"). `202`, because nothing has
 * happened by the time this returns — moving bytes between Drives is queue work (golden rule §2 #7).
 *
 * **Above `GET /:id`** for the same reason as everything else with a literal path on this router.
 */
accountsRouter.post('/rebalance', async (req, res, next) => {
  try {
    const started = await accountsService.beginPoolRebalance();
    await recordAdminAction(req.authUser!, {
      action: 'pool.rebalance-started',
      subject: 'the pool',
      detail: `The Drives were ${started.spreadPercent}% apart, against a tolerance of ${started.tolerancePercent}%.`,
    });
    res.status(202).json(started);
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
    const account = await accountsService.getAccount(id);
    const outcome = await accountsService.beginAccountRemoval(id);
    await recordAdminAction(req.authUser!, {
      action: 'drive.removal-started',
      subject: account.googleEmail,
      detail:
        outcome.status === 'removed'
          ? 'It held nothing, so it left the pool immediately.'
          : `${outcome.copies} copies have to be rebuilt on the other Drives first.`,
    });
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

/**
 * Pausing and resuming a Drive (ARCHITECTURE.md §7 "pausing", Screens.md Screen 10).
 *
 * Two routes rather than one taking a boolean, because they are two different acts to an admin and they carry
 * different weight: pausing can be refused (it would take the pool below the replica count) and resuming
 * never can. A single `PATCH` with a flag would have one of its two directions able to fail for reasons that
 * do not apply to the other.
 */
accountsRouter.post('/:id/pause', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const account = await accountsService.getAccount(id);
    await accountsService.pauseAccount(id);
    await recordAdminAction(req.authUser!, {
      action: 'drive.paused',
      subject: account.googleEmail,
      detail: 'No new copies will be written to this Drive. What it already holds stays readable.',
    });
    res.json({ account: toDto(await accountsService.getAccount(id)) });
  } catch (err) {
    next(err);
  }
});

accountsRouter.post('/:id/resume', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const account = await accountsService.getAccount(id);
    await accountsService.resumeAccount(id);
    await recordAdminAction(req.authUser!, { action: 'drive.resumed', subject: account.googleEmail });
    res.json({ account: toDto(await accountsService.getAccount(id)) });
  } catch (err) {
    next(err);
  }
});

/**
 * This Drive's own headroom (`google_accounts.reserve_bytes`, ARCHITECTURE.md §11).
 *
 * `null` is a real value in the body and means "follow the household setting" — which is different from
 * setting the number that setting currently holds, because it keeps following it as it moves. So the schema
 * admits null rather than treating it as an omission, the same way `/api/me/preferences` admits it for
 * `defaultSpace`.
 */
const reserveSchema = z.object({ reserveBytes: z.number().int().nonnegative().nullable() });

accountsRouter.patch('/:id/reserve', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { reserveBytes } = reserveSchema.parse(req.body);
    const account = await accountsService.getAccount(id);
    await accountsService.setAccountReserve(id, reserveBytes);
    await recordAdminAction(req.authUser!, {
      action: 'drive.headroom-changed',
      subject: account.googleEmail,
      detail:
        reserveBytes === null
          ? 'This Drive now follows the household headroom setting.'
          : `PineVault will leave ${reserveBytes} bytes free on this Drive.`,
    });
    res.json({ account: toDto(await accountsService.getAccount(id)) });
  } catch (err) {
    next(err);
  }
});

/**
 * This Drive's planned end of life (ARCHITECTURE.md §7 "Drive lifecycle").
 *
 * `null` in the body clears it, the same "a real value, not an omission" shape `reserveSchema` above
 * already uses for "follow the household setting" — here it means "no schedule" rather than "follow
 * anything". Nothing about placement or access changes when this is set; it only tells the scheduled
 * `eol-lifecycle` task when to start the evacuation `DELETE /:id` already runs on demand.
 */
const eolSchema = z.object({ eolAt: z.iso.datetime().nullable() });

accountsRouter.patch('/:id/eol', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { eolAt } = eolSchema.parse(req.body);
    const account = await accountsService.getAccount(id);
    const parsed = eolAt === null ? null : new Date(eolAt);
    await accountsService.setAccountEol(id, parsed);
    await recordAdminAction(req.authUser!, {
      action: 'drive.eol-changed',
      subject: account.googleEmail,
      detail:
        parsed === null
          ? 'This Drive no longer has a planned end of life.'
          : `PineVault will start emptying this Drive ahead of ${parsed.toISOString().slice(0, 10)}.`,
    });
    res.json({ account: toDto(await accountsService.getAccount(id)) });
  } catch (err) {
    next(err);
  }
});
