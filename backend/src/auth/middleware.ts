// Session + authorization middleware (backend/) — wraps Better Auth's session cookie check and
// attaches our app-domain user (role, quota) to the request. Every route that touches a node,
// account, member, upload or job goes through `requireSession` first (golden rule §2 #4,
// AGENTS.md).
import type { NextFunction, Request, Response } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { eq } from 'drizzle-orm';
import { auth } from '@/auth';
import { db } from '@/db';
import { users } from '@/db/schema';
import { PasswordChangeRequiredError, ForbiddenError, UnauthorizedError } from '@/lib/errors';

export interface AppUser {
  id: string;
  displayName: string;
  email: string;
  role: 'admin' | 'member';
  quotaBytes: number;
  /** Their password was set by an admin; they can reach nothing until they replace it (Screen 3). */
  mustChangePassword: boolean;
}

/**
 * Resolves a session cookie to our app-domain user, or null if there isn't a usable one.
 *
 * Takes web `Headers` rather than a request so the two callers that don't have an Express request
 * can share it: the tus upload endpoint (src/routes/upload.ts), whose requests are web-standard,
 * and anything else that only holds headers. There is exactly one session check in the app.
 */
export async function resolveAppUserFromHeaders(headers: Headers): Promise<AppUser | null> {
  const session = await auth.api.getSession({ headers });
  if (!session) return null;

  const [appUser] = await db.select().from(users).where(eq(users.id, session.user.id)).limit(1);
  if (!appUser) return null;

  return {
    id: session.user.id,
    displayName: session.user.name,
    email: session.user.email,
    role: appUser.role,
    quotaBytes: appUser.quotaBytes,
    mustChangePassword: appUser.mustChangePassword,
  };
}

/**
 * The Express-request form of {@link resolveAppUserFromHeaders}.
 *
 * Split out of `requireSession` for the routes that can't answer with a JSON error: the Google
 * OAuth return leg is a browser navigation that must always render its popup bridge page
 * (src/routes/accounts.ts), so it authorizes inline instead of through middleware.
 */
export async function resolveAppUser(req: Request): Promise<AppUser | null> {
  return resolveAppUserFromHeaders(fromNodeHeaders(req.headers));
}

export async function requireSession(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const appUser = await resolveAppUser(req);
    if (!appUser) throw new UnauthorizedError();
    if (appUser.mustChangePassword) throw new PasswordChangeRequiredError();

    req.authUser = appUser;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * The same session check without the password gate, for the two places that have to work *while* the
 * gate is up: reading your own profile (so the app can discover it needs to show Screen 3) and setting
 * the password that lifts it.
 *
 * Enforcing the gate in the middleware rather than only in the UI is the point. Screens.md Screen 3
 * says there is no way past that screen; a temporary password handed over in person shouldn't buy
 * lasting access to the API just because the browser was bypassed (golden rule §2 #4).
 */
export async function requireSessionAllowingPasswordChange(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const appUser = await resolveAppUser(req);
    if (!appUser) throw new UnauthorizedError();

    req.authUser = appUser;
    next();
  } catch (err) {
    next(err);
  }
}

// Mount after requireSession. Admin-only routes (ARCHITECTURE.md §8: /api/members/*,
// /api/accounts/*) — denies with the same 404 shape as ForbiddenError so a member probing an
// admin route can't distinguish "forbidden" from "doesn't exist".
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (req.authUser?.role !== 'admin') {
    next(new ForbiddenError());
    return;
  }
  next();
}
