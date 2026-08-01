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
import {
  AccountSuspendedError,
  MaintenanceModeError,
  PasswordChangeRequiredError,
  ForbiddenError,
  ReadOnlyError,
  UnauthorizedError,
} from '@/lib/errors';
import { getSetting } from '@/services/settings';

export interface AppUser {
  id: string;
  displayName: string;
  email: string;
  role: 'admin' | 'member';
  quotaBytes: number;
  /** Their password was set by an admin; they can reach nothing until they replace it (Screen 3). */
  mustChangePassword: boolean;
  /**
   * An admin has switched this account off (`users.suspended_at`, ARCHITECTURE.md §5). Their files are
   * untouched — this is the reversible sibling of removal, and it is our own concept rather than Better
   * Auth's `banned` column, whose endpoint §5 closed after an audit.
   */
  suspended: boolean;
  /** Browsing and downloading only: nothing that adds or destroys bytes (`users.read_only_at`). */
  readOnly: boolean;
  /** Largest single file this member may upload, or null for no limit. Enforced in `reserveUpload`. */
  maxUploadBytes: number | null;
  /** Where their allowance warnings start, short of a refusal. Advisory: nothing is refused for it. */
  softQuotaBytes: number | null;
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
    suspended: appUser.suspendedAt !== null,
    readOnly: appUser.readOnlyAt !== null,
    maxUploadBytes: appUser.maxUploadBytes,
    softQuotaBytes: appUser.softQuotaBytes,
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
    // Suspension is checked *before* the password gate, because it is the stronger fact: a suspended member
    // choosing a new password would be completing a setup that still leaves them refused everywhere, which
    // is a worse experience than being told the truth first (ARCHITECTURE.md §5).
    if (appUser.suspended) throw new AccountSuspendedError();
    if (appUser.mustChangePassword) throw new PasswordChangeRequiredError();

    req.authUser = appUser;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Refuses the acts that change what the pool is holding, for a member an admin has put in read-only
 * (`users.read_only_at`, DESIGN.md §4.12).
 *
 * Mounted **after** `requireSession` on the specific routes that add or destroy bytes — upload, copy,
 * delete, purge, empty the trash — rather than on a whole router, because that is where the line is drawn
 * and drawing it anywhere else would make read-only mean something the docs do not say. Browsing,
 * downloading, renaming, moving, starring and organising spaces are all deliberately untouched: none of
 * them can cost anybody a file.
 *
 * The tus endpoint re-applies this by hand (`src/routes/upload.ts`), because tus is mounted above the
 * router and every concern the router applies as middleware has to be re-applied inside its hooks — the
 * same lesson §5 records about the password gate, which was untrue of exactly that route.
 */
export function denyWhenReadOnly(req: Request, _res: Response, next: NextFunction): void {
  if (req.authUser?.readOnly) {
    next(new ReadOnlyError());
    return;
  }
  next();
}

/**
 * The household-wide sibling of {@link denyWhenReadOnly} — `settings.maintenanceMode`, mounted on
 * exactly the same routes and for the same reason: those are the acts that change what the pool holds
 * (upload, copy, delete, purge, empty the trash). Applies to **everyone**, admin included — the whole
 * point of the flag is "nothing writes to the pool right now", not "members can't write right now".
 *
 * A read per request rather than the module-variable pattern `driveRetryMaxAttempts` uses
 * (`routes/settings.ts`): this file already imports `services/settings` nowhere near a Drive token, so
 * there's no acyclic-import constraint pushing it out, and `getSetting` is already cached in-process
 * (`services/settings.ts`) — a second cache here would just be the same value read through a different
 * door. Failing the settings read falls back to *off*, matching this registry's own "fail safe" posture:
 * a database hiccup must not turn every write route in the app into a 503 (AGENTS.md §12).
 */
export async function denyWhenMaintenanceMode(_req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    if ((await getSetting('maintenanceMode')) === 1) {
      next(new MaintenanceModeError());
      return;
    }
    next();
  } catch {
    next();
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
 *
 * **A suspended member is let through here too**, and for the identical reason: `/api/me` is how the app
 * discovers *why* it is being refused, and a member who cannot be told gets a blank app with no
 * explanation (DESIGN.md §6.5). It buys nothing — this reads their own profile, and the writes beneath it
 * are behind the ordinary `requireSession`, which refuses them.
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
