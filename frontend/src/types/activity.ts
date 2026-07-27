export type ActivityPhase = 'in-progress' | 'finished' | 'failed';

export interface ActivityEntry {
  id: string;
  fileName: string;
  phase: ActivityPhase;
  statusLabel: string;
  /** 0-100, only meaningful for a determinate in-progress entry. */
  progress?: number;
  /** True for the "working" phase — indeterminate, no meaningful percentage. */
  indeterminate?: boolean;
  updatedAt: string;
  errorMessage?: string;
}
