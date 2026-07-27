import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Input } from '@/components/Input';

interface NewFolderDialogProps {
  open: boolean;
  siblingNames: string[];
  onCreate: (name: string) => void;
  onCancel: () => void;
}

/**
 * Screens.md Screen 7 — New folder: one field, placeholder "Folder name".
 * This completes instantly (nothing heavy happens behind it), so it never
 * shows a progress state — only the inline "name already in use" error.
 */
export function NewFolderDialog({ open, siblingNames, onCreate, onCancel }: NewFolderDialogProps) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the form when the dialog opens — adjusting state during render
  // (rather than in an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setValue('');
      setError(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Enter a name.');
      return;
    }
    if (siblingNames.some((name) => name.toLowerCase() === trimmed.toLowerCase())) {
      setError('An item with this name already exists here.');
      return;
    }
    onCreate(trimmed);
  }

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-new-folder-title">
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="pv-dialog__title" id="pv-new-folder-title">
          New folder
        </h2>
        <div className="pv-dialog__body">
          <Input
            ref={inputRef}
            label="Folder name"
            placeholder="Folder name"
            value={value}
            error={error ?? undefined}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
          />
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm">
            Create folder
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
