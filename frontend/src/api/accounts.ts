// /api/accounts/* (ARCHITECTURE.md §8) — admin-only pooled Google Drives: linking, health, capacity.
// Linking is admin-only by design and has no member-facing counterpart (golden rule §2 #11).
import { api } from '@/api/client';
import type { AccountRemoval, PoolAccount, PoolHealth, StartedAccountLink } from '@/types/accounts';
import type { PoolReport, RebalanceStart } from '@/types/pool';

/**
 * Tag on the message the OAuth popup posts back when Google's consent finishes
 * (backend/src/lib/oauthBridge.ts). Declared here independently — the two
 * projects share no code, only this agreed value (AGENTS.md §2 #10).
 */
export const ACCOUNT_LINK_MESSAGE_SOURCE = 'pinevault-account-link';

export function listAccounts(): Promise<PoolAccount[]> {
  return api.get<{ accounts: PoolAccount[] }>('/accounts').then((res) => res.accounts);
}

export function getAccount(id: string): Promise<PoolAccount> {
  return api.get<{ account: PoolAccount }>(`/accounts/${id}`).then((res) => res.account);
}

/** Redundancy state of the pool as a whole — the one figure the admin overview can't derive itself. */
export function getPoolHealth(): Promise<PoolHealth> {
  return api.get<PoolHealth>('/accounts/pool-health');
}

/**
 * Begins adding `ownerUserId`'s Drive to the pool: returns the URL that owner completes at
 * Google's own consent screen. No token ever reaches this side of the wire — the result of the
 * consent comes back as a message from the popup, carrying an outcome and an account id at most.
 */
export function startLink(ownerUserId: string): Promise<StartedAccountLink> {
  return api.post<StartedAccountLink>('/accounts/link/start', { ownerUserId });
}

/**
 * Takes a Drive out of the pool. Answers `204` when it held nothing and is already gone, or `202`
 * with the work ahead when its copies have to be rebuilt on other Drives first — the client wrapper
 * turns a 204 into `undefined`, so the empty case is normalised here rather than at the call site.
 * A pool that couldn't rebuild them rejects with an ApiError carrying the reason.
 */
export function removeAccount(id: string): Promise<AccountRemoval> {
  return api
    .delete<AccountRemoval | undefined>(`/accounts/${id}`)
    .then((outcome) => outcome ?? { status: 'removed' });
}

/**
 * Begins re-consent for a Drive already in the pool whose permission has lapsed. Symmetrical with
 * {@link startLink} — same pop-up, same message back — but the backend updates the existing account
 * rather than adding one, and Google is asked to pre-select that Drive's own address.
 */
export function renewAccount(id: string): Promise<StartedAccountLink> {
  return api.post<StartedAccountLink>(`/accounts/${id}/renew`);
}

/**
 * The three pool-wide facts neither the account list nor the roster can derive: the allocation guardrail,
 * the pool's headroom, and whether the grants look like a consent screen still in Testing.
 *
 * One request rather than three, because they are read together on one screen and the backend's database
 * is slow on its first query after a quiet period.
 */
export function getPoolReport(): Promise<PoolReport> {
  return api.get<PoolReport>('/accounts/pool-report');
}

/**
 * Stops new copies being written to this Drive, without evacuating it.
 *
 * The gentle counterpart to removal, for a Drive that is nearly full or whose owner is travelling: what it
 * already holds stays readable and stays counted, and resuming is instant. Refused when it would leave the
 * pool with fewer writable Drives than a chunk needs copies — the ApiError carries that reason.
 */
export function pauseAccount(id: string): Promise<PoolAccount> {
  return api.post<{ account: PoolAccount }>(`/accounts/${id}/pause`).then((res) => res.account);
}

export function resumeAccount(id: string): Promise<PoolAccount> {
  return api.post<{ account: PoolAccount }>(`/accounts/${id}/resume`).then((res) => res.account);
}

/**
 * Sets how much free space PineVault leaves alone on this one Drive.
 *
 * `null` means "follow the household setting", which is not the same as passing the number that setting
 * currently holds — it keeps following it as an admin moves it.
 */
export function setAccountReserve(id: string, reserveBytes: number | null): Promise<PoolAccount> {
  return api
    .patch<{ account: PoolAccount }>(`/accounts/${id}/reserve`, { reserveBytes })
    .then((res) => res.account);
}

/**
 * Sets or clears this Drive's planned end of life.
 *
 * `null` clears it. Setting a date changes nothing about placement or access on its own — it only tells
 * the scheduled maintenance when to start emptying this Drive ahead of the date, the same evacuation
 * {@link removeAccount} runs on demand.
 */
export function setAccountEol(id: string, eolAt: string | null): Promise<PoolAccount> {
  return api.patch<{ account: PoolAccount }>(`/accounts/${id}/eol`, { eolAt }).then((res) => res.account);
}

/**
 * Evens out how full the pooled Drives are, by moving copies from the fullest to the emptiest.
 *
 * Measured in *fill percentage*, not bytes: a 15 GB Drive and a 2 TB Drive holding the same number of bytes
 * are not balanced. Nothing has moved by the time this resolves — the work is queued, and the returned
 * `jobId` is the row to watch it on. Refused when the pool has fewer than two writable Drives or is already
 * inside its tolerance.
 */
export function rebalancePool(): Promise<RebalanceStart> {
  return api.post<RebalanceStart>('/accounts/rebalance');
}
