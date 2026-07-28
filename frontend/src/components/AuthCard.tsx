import type { ReactNode } from 'react';
import { Logo } from '@/components/Logo';
import './AuthCard.css';

interface AuthCardProps {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthCard({ title, description, children, footer }: AuthCardProps) {
  return (
    <div className="pv-auth">
      <div className="pv-auth__card">
        <div className="pv-auth__brand">
          <Logo />
        </div>
        <h1 className="pv-auth__title">{title}</h1>
        {description && <p className="pv-auth__description">{description}</p>}
        <div className="pv-auth__body">{children}</div>
      </div>
      {footer && <div className="pv-auth__footer">{footer}</div>}
    </div>
  );
}
