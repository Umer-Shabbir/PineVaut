// /api/audit (Architecture.md §8, Design.md §4.12) — admin-only: what the admins did.
//
// Read-only, and there is nothing else to add here: rows are written by the server as a side effect of the
// action they describe, so the client cannot write one, and there is no delete because an audit log an admin
// can edit is not one.
import { api } from '@/api/client';
import type { AuditPage } from '@/types/audit';

export function listAdminActions(limit = 50, offset = 0): Promise<AuditPage> {
  return api.get<AuditPage>(`/audit?limit=${limit}&offset=${offset}`);
}
