import { useState } from 'react';
import { Card, CardFooterLink } from '@/components/Card';
import { StatusPill } from '@/components/StatusPill';
import { Button } from '@/components/Button';
import type { SetupChecklist, SetupChecklistItem } from '@/types/setup';
import './SetupChecklistCard.css';

interface SetupChecklistCardProps {
  checklist: SetupChecklist;
  /** Toggles one of the two self-attested items on or off (backs onto PATCH /api/settings). */
  onToggleAttested: (id: 'consentScreenPublished' | 'masterKeyBackedUp', done: boolean) => Promise<void>;
}

/**
 * ARCHITECTURE.md §9's deployment run-through is nine ordered steps in a document; this is the five of
 * them that are checkable or attestable from inside the app (`/api/setup`, `backend/src/services/setup.ts`).
 *
 * Two are read directly (Drives linked, the upkeep seen recently) and cannot be toggled here — they
 * follow from the pool's own state. Three are self-attested: two are plain switches an admin flips once
 * they've actually done the thing (the app cannot verify either), and the restore drill is read from its
 * own recorded result rather than attested, since the app genuinely ran it.
 */
export function SetupChecklistCard({ checklist, onToggleAttested }: SetupChecklistCardProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const allDone = checklist.doneCount === checklist.total;

  async function handleToggle(item: SetupChecklistItem) {
    if (item.id !== 'consentScreenPublished' && item.id !== 'masterKeyBackedUp') return;
    setBusyId(item.id);
    try {
      await onToggleAttested(item.id, !item.done);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card
      label="Setup checklist"
      aside={
        <StatusPill tone={allDone ? 'success' : 'neutral'}>
          {checklist.doneCount} of {checklist.total} done
        </StatusPill>
      }
      footer={!allDone ? <CardFooterLink to="/settings">See maintenance and recovery</CardFooterLink> : undefined}
    >
      <ul className="pv-setup-checklist">
        {checklist.items.map((item) => (
          <li key={item.id} className="pv-setup-checklist__row">
            <div className="pv-setup-checklist__identity">
              <span className="pv-setup-checklist__name">{item.label}</span>
              <span className="pv-setup-checklist__detail">{item.detail}</span>
            </div>
            <div className="pv-setup-checklist__state">
              {item.selfAttested ? (
                <Button
                  variant={item.done ? 'secondary' : 'primary'}
                  size="sm"
                  loading={busyId === item.id}
                  disabled={busyId !== null}
                  onClick={() => handleToggle(item)}
                >
                  {item.done ? 'Mark not done' : 'Confirm done'}
                </Button>
              ) : (
                <StatusPill tone={item.done ? 'success' : 'warning'}>{item.done ? 'Done' : 'Not yet'}</StatusPill>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
