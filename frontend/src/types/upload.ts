export type UploadStatus =
  | 'waiting'
  | 'uploading'
  | 'paused'
  | 'working'
  | 'finished'
  | 'failed'
  | 'refused'
  /**
   * A file of that name is already in the folder, and the member has a choice to make (DESIGN.md
   * §4.6). Distinct from `refused`, which is an over-allowance the member can do nothing about from
   * the tray, and from `failed`, which is something going wrong: this is a question.
   *
   * It exists because uploading a new version of a file used to mean deleting the old one first, and
   * `Replace` makes that one act — with the previous version going to the trash rather than away.
   */
  | 'name-taken'
  /**
   * This one file is larger than the biggest single upload this member's account allows
   * (`users.max_upload_bytes`, DESIGN.md §4.12).
   *
   * Its own state rather than a `refused` with different numbers, because the remedies are opposite and a
   * member has to be able to tell them apart: `refused` means "free something up or ask for more allowance",
   * and this means "this file is too big however much room you have". Presenting it as an over-allowance
   * would send somebody deleting files to make space for a file that would still be refused.
   */
  | 'too-large'
  /**
   * Chosen while offline and held in this browser until there is a connection (the PWA phase,
   * `Architecture.md` §2 "queues uploads"; `lib/offlineUploadQueue.ts`).
   *
   * An addition beyond Screens.md, which enumerates the states of Screen 6 and Screen 8 without an
   * offline one, because offline was a later phase when those were written. Reusing `waiting` was the
   * alternative and it would have been dishonest: `waiting` means "queued behind another transfer, this
   * is moving shortly", and this means "nothing will happen until your connection comes back".
   */
  | 'queued';

export interface UploadItem {
  id: string;
  name: string;
  sizeBytes: number;
  status: UploadStatus;
  /** 0-100. Only meaningful while status is 'uploading'. */
  progress: number;
  errorMessage?: string;
  /** Set only when status is 'refused' — the over-allowance arithmetic. */
  requiredBytes?: number;
  remainingBytes?: number;
  /** Set only when status is 'too-large' — the per-file ceiling this account carries. */
  limitBytes?: number;
  /**
   * Which limit ran out: the whole allowance the admin set, or the amount the member set aside for
   * this one space (DESIGN.md §3). They read differently — the second one the member can fix
   * themselves.
   */
  quotaScope?: 'account' | 'space';
  /**
   * Set only when status is 'name-taken'. False means a *folder* is in the way, and there is nothing
   * to offer but a different name — replacing a folder with a file would trash a whole subtree, which
   * no upload dialog should do by accident (the server refuses it outright too).
   */
  existingIsFile?: boolean;
  /** ISO timestamp of the last status change — drives the activity panel's relative time (Screens.md Screen 8). */
  updatedAt?: string;
  /**
   * Whether Retry can actually do anything for a `failed` row — i.e. whether this browser still holds the
   * file's bytes.
   *
   * Absent means yes, which is every row created in this session. It is false only for a failed upload put
   * back after a reload whose bytes were already all on the server, because the local copy is given back at
   * that point (`lib/offlineUploadQueue.ts` `releaseBytes`). Offering a Retry there would offer a button
   * that cannot work — the same reason Screens.md Screen 6 renders a batch control only when it would do
   * something.
   */
  retryable?: boolean;
}
