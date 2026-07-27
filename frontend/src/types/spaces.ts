// A space is a member's own named subdivision of the allowance the admin gave them (DESIGN.md §3).
// Defined here independently of the backend's own type — the two sides share no code, only the API
// contract in ARCHITECTURE.md §8 (AGENTS.md §2 #10).

export interface Space {
  id: string;
  name: string;
  /** null = no sub-limit; this space is bounded only by the member's overall allowance. */
  allowanceBytes: number | null;
  usedBytes: number;
  /** Files and folders together — a space can only be deleted when this is 0. */
  itemCount: number;
  createdAt: string;
}
