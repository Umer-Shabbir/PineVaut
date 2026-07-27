import { useEffect } from 'react';
import type { ReactNode } from 'react';
import './Dialog.css';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  describedBy?: string;
  role?: 'dialog' | 'alertdialog';
  children: ReactNode;
}

/**
 * Shared shell for the file-action dialogs (Screens.md Screen 7): centred,
 * max 480px, surface colour, overlay shadow, page dimmed behind. Individual
 * dialogs (Rename, New folder, Move, Delete) compose their own body/footer
 * inside this shell so they read as one place.
 */
export function Dialog({ open, onClose, labelledBy, describedBy, role = 'dialog', children }: DialogProps) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="pv-dialog-overlay">
      <div
        className="pv-dialog"
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
      >
        {children}
      </div>
    </div>
  );
}
