// /api/invites/* — the one route group a signed-in session is not behind (ARCHITECTURE.md §5 "Invite
// links", §8).
//
// It has to be reachable without a session, because the person using it has no way to get one: they were
// created by an admin and have no password, by design. The link *is* the credential — signed with a key
// derived from `BETTER_AUTH_SECRET`, single-use against a hash in `users`, and expiring (see
// src/lib/inviteToken.ts). It buys exactly one capability: setting this one member's password, once.
//
// Two things this endpoint group deliberately will not do. It never distinguishes a forged link from a
// spent one, an expired one, or one naming somebody who has been removed — one sentence covers all four,
// or this becomes a way to probe who exists (AGENTS.md §2 #4). And it never signs anybody in: the response
// to accepting is `204`, and the browser then signs in through the ordinary credential endpoint with the
// password the member just chose. Minting a session here would mean a second way into an authenticated
// state, which is not something worth having two of.
import { Router } from 'express';
import { z } from 'zod';
import { acceptInvite, describeInvite } from '@/services/invites';

export const invitesRouter = Router();

/**
 * Tokens are long, base64url, and carry one `.` separator. Bounded so a megabyte of junk in the path is
 * refused by the schema rather than by the HMAC (`AGENTS.md` §7 — validate at the boundary).
 */
const tokenParamSchema = z.object({
  token: z.string().min(16).max(1024).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});

/** Length only, matching `POST /api/me/password` — password rules live in one place (src/auth/index.ts). */
const acceptSchema = z.object({ password: z.string().min(8).max(256) });

invitesRouter.get('/:token', async (req, res, next) => {
  try {
    const { token } = tokenParamSchema.parse(req.params);
    // Name and email only. It is the person's own name, shown to the person standing there — but nothing
    // else about them, and nothing at all about the household.
    res.json({ invite: await describeInvite(token) });
  } catch (err) {
    next(err);
  }
});

invitesRouter.post('/:token', async (req, res, next) => {
  try {
    const { token } = tokenParamSchema.parse(req.params);
    const { password } = acceptSchema.parse(req.body);
    await acceptInvite(token, password);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
