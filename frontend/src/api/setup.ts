// GET /api/setup (ARCHITECTURE.md §8) — the first-run setup checklist read on the Overview. Admin-only
// on the server; the page that renders this is behind RequireAdmin (App.tsx), which mirrors that gate
// rather than being it.
import { api } from '@/api/client';
import type { SetupChecklist } from '@/types/setup';

export function getSetupChecklist(): Promise<SetupChecklist> {
  return api.get<SetupChecklist>('/setup');
}
