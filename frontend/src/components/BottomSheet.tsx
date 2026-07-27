import { useEffect } from 'react';
import type { ReactNode } from 'react';
import './BottomSheet.css';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

export function BottomSheet({ open, onClose, title, children }: BottomSheetProps) {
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
    <div className="pv-sheet-overlay">
      <button type="button" className="pv-sheet-overlay__scrim" onClick={onClose} aria-label="Close" />
      <div className="pv-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="pv-sheet__handle" aria-hidden="true" />
        {title && <p className="pv-sheet__title">{title}</p>}
        {children}
      </div>
    </div>
  );
}
