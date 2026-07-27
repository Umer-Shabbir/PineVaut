import type { ReactNode } from 'react';
import { Button } from '@/components/Button';
import './EmptyState.css';

interface EmptyStateAction {
  label: string;
  onClick: () => void;
}

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: EmptyStateAction;
  tone?: 'default' | 'error';
}

export function EmptyState({ icon, title, description, action, tone = 'default' }: EmptyStateProps) {
  return (
    <div className={`pv-empty${tone === 'error' ? ' pv-empty--error' : ''}`}>
      <div className="pv-empty__icon">{icon}</div>
      <p className="pv-empty__title">{title}</p>
      {description && <p className="pv-empty__description">{description}</p>}
      {action && (
        <Button variant={tone === 'error' ? 'secondary' : 'primary'} size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
