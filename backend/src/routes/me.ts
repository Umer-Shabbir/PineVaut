// /api/me — the logged-in user's own profile (ARCHITECTURE.md §8). Not part of the original
// route-group list: added because no other route returns a member's own role/quota/usedBytes —
// `/api/members` (which has that data) is admin-only (AGENTS.md §2 #11 / requireAdmin), and
// Better Auth's `/api/auth/get-session` only carries identity fields, not our app-domain ones
// (ARCHITECTURE.md §4's closing note: role/quota live in `users`, not Better Auth's `user`).
// Thin by construction: requireSession (src/auth/middleware.ts) already resolves
// id/displayName/email/role/quotaBytes onto req.authUser; only usedBytes needs deriving.
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { auth } from '@/auth';
import { requireSession, requireSessionAllowingPasswordChange } from '@/auth/middleware';
import {
  PREFERENCE_GROUPS,
  PREFERENCE_KEYS,
  type PreferenceKey,
} from '@/services/preferenceRegistry';
import {
  listPreferences,
  resetPreference,
  updatePreferences,
  type PreferenceView,
} from '@/services/preferences';
import { getSetting } from '@/services/settings';
import {
  changeOwnDisplayName,
  changeOwnPassword,
  getUsedBytes,
  listOwnSessions,
  revokeOtherOwnSessions,
  revokeOwnSession,
} from '@/services/users';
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
        /**
         * **The three facts about their own access a member is told** (DESIGN.md §4.12).
         *
         * `suspended` has to be here or it is nowhere: this route is the only one a suspended session can
         * reach (src/auth/middleware.ts), so it is the only place the app can learn why everything else is
         * answering `403` — the same argument `mustChangePassword` above rests on.
         *
         * `readOnly` and `maxUploadBytes` are told for the reason `previewMaxBytes` below is: the browser
         * has to decide what to *offer*. A member in read-only should not be shown an upload button that
         * will be refused, and a file over the per-member cap should be turned away in the tray rather than
         * after a transfer. The server enforces both regardless of what the client believes — these shape
         * what is offered, never what is permitted.
         */
        suspended: req.authUser!.suspended,
        readOnly: req.authUser!.readOnly,
        maxUploadBytes: req.authUser!.maxUploadBytes,
        /**
         * Where their own warnings start, short of the allowance. Advisory by construction — nothing is
         * ever refused for it (`users.soft_quota_bytes`), so telling the member is the whole point of it
         * existing: an admin setting it is asking for them to be warned, and only the browser can warn.
         */
        softQuotaBytes: req.authUser!.softQuotaBytes,
        /**
         * **The one household setting a member is told**, and the reason is that the alternative is
         * worse: the browser has to decide whether clicking a file name opens a preview or starts a
         * download (DESIGN.md §4.8), and a constant compiled into the bundle would go stale the moment
         * an admin moved the setting. `/api/settings` stays admin-only (ARCHITECTURE.md §8, §11) — this
         * is one threshold, it is not policy anybody can act on, and the server enforces it regardless
         * of what the client believes.
         */
        previewMaxBytes: await getSetting('previewMaxBytes'),
        /**
         * **The household default for where a member's allowance bar turns amber**
         * (`settings.memberNearQuotaPercent`, DESIGN.md §4.12), sent for the same reason
         * `previewMaxBytes` above is: the browser draws the bar's colour, so a constant compiled into
         * the bundle would go stale the moment an admin moved the setting. Superseded by `softQuotaBytes`
         * above when that is set — a member's own threshold is more specific than the household one, and
         * `UserMenu.tsx` / `QuotaBar.tsx` both already give the per-member figure precedence.
         */
        memberNearQuotaPercent: await getSetting('memberNearQuotaPercent'),
        /**
         * **Whole-app maintenance mode** (`settings.maintenanceMode`) — told to every member, admin
         * included, for the same reason `suspended` above is: it is the reason upload/copy/delete are
         * about to be refused, and a member who cannot be told why gets a blank-feeling app rather than
         * an explanation (DESIGN.md §6.5). The server enforces the refusal regardless of what this says;
         * the value here only lets the app show a banner and disable the affected buttons up front.
         */
        maintenanceMode: (await getSetting('maintenanceMode')) === 1,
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

/**
 * Self-service account management (DESIGN.md §4.9).
 *
 * **Behind the password gate, unlike everything above.** `/api/me` as a whole stays reachable while
 * `must_change_password` is set, because that is how the app discovers the gate and how Screen 3 lifts it
 * (ARCHITECTURE.md §5) — but that exemption exists for exactly those two things. Renaming yourself and
 * managing sessions are ordinary authenticated actions, so they get the ordinary middleware: a member who
 * hasn't chosen their own password yet has nothing to do here.
 */
const accountRouter = Router();
accountRouter.use(requireSession);

const displayNameSchema = z.object({ displayName: z.string().trim().min(1).max(80) });

accountRouter.patch('/', async (req, res, next) => {
  try {
    const { displayName } = displayNameSchema.parse(req.body);
    const updated = await changeOwnDisplayName(fromNodeHeaders(req.headers), displayName);
    res.json({ user: { id: req.authUser!.id, displayName: updated } });
  } catch (err) {
    next(err);
  }
});

/**
 * Which session is asking, so the list can mark it and "sign out everywhere else" can spare it.
 *
 * Resolved here rather than added to `req.authUser`: the middleware's job is authorization, and only these
 * three routes care *which* session it is (`src/auth/middleware.ts`). One extra in-process call on three
 * rarely-used routes is cheaper than a field every route would carry.
 */
async function currentSessionId(req: Request): Promise<string | null> {
  const resolved = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  return resolved?.session.id ?? null;
}

accountRouter.get('/sessions', async (req, res, next) => {
  try {
    const sessions = await listOwnSessions(req.authUser!.id, await currentSessionId(req));
    res.json({ sessions });
  } catch (err) {
    next(err);
  }
});

accountRouter.delete('/sessions/:id', async (req, res, next) => {
  try {
    const { id } = z.object({ id: z.string().min(1).max(255) }).parse(req.params);
    await revokeOwnSession(fromNodeHeaders(req.headers), req.authUser!.id, id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

accountRouter.post('/sessions/revoke-others', async (req, res, next) => {
  try {
    const ended = await revokeOtherOwnSessions(
      fromNodeHeaders(req.headers),
      req.authUser!.id,
      await currentSessionId(req),
    );
    res.json({ ended });
  } catch (err) {
    next(err);
  }
});

/**
 * The member's own preferences (DESIGN.md §4.10, ARCHITECTURE.md §11 "One member's own preferences").
 *
 * Here rather than in a route group of its own, and that is the whole security argument for the shape:
 * everything under `/api/me` is scoped to the session **by construction** — no route takes a user id, so
 * none of them can be pointed at anyone else. A `/api/preferences/:userId` would have had to re-derive that
 * property from an authorization check on every verb, which is the surface ARCHITECTURE.md §5 spent an audit
 * closing on `/api/auth/admin/*`.
 *
 * Distinct from `/api/settings`, which stays admin-only: that is household-wide policy and this is one
 * person's own view of their own files. The one place they meet is `previewMaxBytes` on `GET /` above, and
 * the note there says why that single threshold crosses over.
 */
function toPreferenceDto(view: PreferenceView) {
  return {
    key: view.key,
    value: view.value,
    isDefault: view.isDefault,
    label: view.definition.label,
    help: view.definition.help,
    group: view.definition.group,
    kind: view.definition.kind,
    choices: view.definition.choices,
    default: view.definition.default,
  };
}

function preferencesBody(views: PreferenceView[]) {
  // The group copy travels with the values so the screen has one source for both, exactly as the admin
  // Settings screen reads its labels and help off the registry rather than restating them.
  return { preferences: views.map(toPreferenceDto), groups: PREFERENCE_GROUPS };
}

accountRouter.get('/preferences', async (req, res, next) => {
  try {
    res.json(preferencesBody(await listPreferences(req.authUser!.id)));
  } catch (err) {
    next(err);
  }
});

/**
 * `{ "theme": "system", "density": "compact" }` — a partial map, so the screen can save one control or a
 * whole card with the same request. `null` is a real value here (it is what `defaultSpace` means by "the
 * first one"), so the schema has to admit it rather than treating it as an omission.
 *
 * Unknown keys and unacceptable values are refused as a whole rather than partly applied
 * (`services/preferences.ts`), which is why this schema stays loose and the service stays strict: one place
 * decides what a preference may hold.
 */
const preferencesUpdateSchema = z.record(z.string(), z.union([z.string().max(64), z.null()]));

accountRouter.patch('/preferences', async (req, res, next) => {
  try {
    const changes = preferencesUpdateSchema.parse(req.body);
    res.json(preferencesBody(await updatePreferences(req.authUser!.id, changes)));
  } catch (err) {
    next(err);
  }
});

const preferenceKeyParamSchema = z.object({
  key: z.enum(PREFERENCE_KEYS as [PreferenceKey, ...PreferenceKey[]]),
});

/** Back to the registry's default — which deletes the row rather than writing the default into it. */
accountRouter.delete('/preferences/:key', async (req, res, next) => {
  try {
    const { key } = preferenceKeyParamSchema.parse(req.params);
    res.json(preferencesBody(await resetPreference(req.authUser!.id, key)));
  } catch (err) {
    next(err);
  }
});

meRouter.use(accountRouter);
