// /api/spaces/* (ARCHITECTURE.md §8) — the member's own spaces. Nothing here is admin-facing:
// the admin sets the total allowance, the member decides how to divide it (DESIGN.md §4.4).
import { api } from '@/api/client';
import type { Space } from '@/types/spaces';

export function listSpaces(): Promise<Space[]> {
  return api.get<{ spaces: Space[] }>('/spaces').then((res) => res.spaces);
}

export function createSpace(name: string, allowanceBytes: number | null): Promise<Space> {
  return api.post<{ space: Space }>('/spaces', { name, allowanceBytes }).then((res) => res.space);
}

/**
 * Omitting a field leaves it alone; passing `allowanceBytes: null` explicitly is how a member
 * removes a cap, which is why the parameter is a partial rather than a full object.
 */
export function updateSpace(
  id: string,
  changes: { name?: string; allowanceBytes?: number | null },
): Promise<Space> {
  return api.patch<{ space: Space }>(`/spaces/${id}`, changes).then((res) => res.space);
}

export function deleteSpace(id: string): Promise<void> {
  return api.delete(`/spaces/${id}`);
}
