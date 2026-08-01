// DTOs for GET /api/setup (ARCHITECTURE.md §8, §9 "Deployment run-through") — the first-run setup
// checklist on the Overview. Defined here independently of the backend's own types, like every other
// type in this folder (AGENTS.md §2 #10).

export type SetupChecklistItemId =
  | 'accountsLinked'
  | 'maintenancePinger'
  | 'consentScreenPublished'
  | 'masterKeyBackedUp'
  | 'restoreDrillRun';

export interface SetupChecklistItem {
  id: SetupChecklistItemId;
  label: string;
  done: boolean;
  /** One already-worded sentence — what "done" and "not done" each mean for this item. */
  detail: string;
  /** True for the three the app takes an admin's word for rather than verifying itself. */
  selfAttested: boolean;
}

export interface SetupChecklist {
  items: SetupChecklistItem[];
  doneCount: number;
  total: number;
}
