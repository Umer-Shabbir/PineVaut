// /api/me — the logged-in user's own profile (ARCHITECTURE.md §8). Not part of the original
// route-group list: added because no other route returns a member's own role/quota/usedBytes —
// `/api/members` (which has that data) is admin-only (AGENTS.md §2 #11 / requireAdmin), and
// Better Auth's `/api/auth/get-session` only carries identity fields, not our app-domain ones
// (ARCHITECTURE.md §4's closing note: role/quota live in `users`, not Better Auth's `user`).
// Thin by construction: requireSession (src/auth/middleware.ts) already resolves
// id/displayName/email/role/quotaBytes onto req.authUser; only usedBytes needs deriving.
import { Router } from 'express';
import { z } from 'zod';
import { requireSessionAllowingPasswordChange } from '@/auth/middleware';
import { changeOwnPassword, getUsedBytes } from '@/services/users';
import { fromNodeHeaders } from 'better-auth/node';

export const meRouter = Router();
// The one route group that stays reachable while `must_change_password` is set — this is how the app
// finds out it has to show Screen 3, and how that screen lifts the gate (src/auth/middleware.ts).
meRouter.use(requireSessionAllowingPasswordChange);

meRouter.get('/', async (req, res, next) => {
  try {
    const usedBytes = await getUsedBytes(req.authUser!.id);
    res.json({
      user: {
        id: req.authUser!.id,
        displayName: req.authUser!.displayName,
        email: req.authUser!.email,
        role: req.authUser!.role,
        quotaBytes: req.authUser!.quotaBytes,
        usedBytes,
        mustChangePassword: req.authUser!.mustChangePassword,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Length only. Anything stricter belongs in one place, and Better Auth already owns password rules
// (src/auth/index.ts); the frontend shows strength as it's typed (Screens.md Screen 3).
const passwordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(256),
});

/**
 * Screens.md Screen 3 — the member replacing the password an admin gave them. Scoped to the session's
 * own user by construction: there is no id in the body, so this cannot be pointed at anyone else.
 */
meRouter.post('/password', async (req, res, next) => {
  try {
    const body = passwordSchema.parse(req.body);
    const cookies = await changeOwnPassword(
      fromNodeHeaders(req.headers),
      req.authUser!.id,
      body.currentPassword,
      body.newPassword,
    );
    // Revoking the other sessions rotates this one's token, and the replacement only reaches the
    // browser if Better Auth's own Set-Cookie headers are carried onto this response. Without this the
    // member is signed out the instant they finish setting themselves up.
    for (const cookie of cookies) res.append('Set-Cookie', cookie);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
