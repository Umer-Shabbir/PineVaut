import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import './RenameDialog.css';

interface RenameDialogProps {
  open: boolean;
  currentName: string;
  siblingNames: string[];
  submitting?: boolean;
  serverError?: string | null;
  onSubmit: (newName: string) => void;
  onCancel: () => void;
}

/** Screens.md Screen 7 — Rename: one field pre-filled and pre-selected, primary "Rename". */
export function RenameDialog({
  open,
  currentName,
  siblingNames,
  submitting = false,
  serverError = null,
  onSubmit,
  onCancel,
}: RenameDialogProps) {
  const [value, setValue] = useState(currentName);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the form when the dialog opens — adjusting state during render
  // (rather than in an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setValue(currentName);
      setValidationError(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setValidationError('Enter a name.');
      return;
    }
    if (trimmed !== currentName && siblingNames.some((name) => name.toLowerCase() === trimmed.toLowerCase())) {
      setValidationError('An item with this name already exists here.');
      return;
    }
    setValidationError(null);
    if (trimmed === currentName) {
      onCancel();
      return;
    }
    onSubmit(trimmed);
  }

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-rename-title">
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="pv-dialog__title" id="pv-rename-title">
          Rename
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}
          <Input
            ref={inputRef}
            label="Name"
            value={value}
            error={validationError ?? undefined}
            onChange={(e) => {
              setValue(e.target.value);
              if (validationError) setValidationError(null);
            }}
            disabled={submitting}
          />
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" size="sm" loading={submitting}>
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
