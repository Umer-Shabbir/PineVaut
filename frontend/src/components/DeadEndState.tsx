import type { ReactNode } from 'react';
import { Button } from '@/components/Button';
import { Logo } from '@/components/Logo';
import './DeadEndState.css';

interface DeadEndStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  actionLabel: string;
  onAction: () => void;
  tone?: 'default' | 'error';
}

/**
 * Screens.md Screen 15 — the shared layout behind all three dead-end pages
 * (Forbidden, NotFound, ServerError): a single line-drawn icon, muted text,
 * one primary action, no chrome. Deliberately outside AppShell — a member who
 * wandered somewhere they can't access shouldn't see the admin nav, and a
 * server failure can't assume the shell around it still works.
 */
export function DeadEndState({ icon, title, description, actionLabel, onAction, tone = 'default' }: DeadEndStateProps) {
  return (
    <div className={`pv-deadend${tone === 'error' ? ' pv-deadend--error' : ''}`}>
      <span className="pv-deadend__brand">
        <Logo />
      </span>
      <div className="pv-deadend__icon">{icon}</div>
      <h1 className="pv-deadend__title">{title}</h1>
      <p className="pv-deadend__description">{description}</p>
      <Button onClick={onAction}>{actionLabel}</Button>
    </div>
  );
}
