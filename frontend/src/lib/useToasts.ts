import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToastItem, ToastTone } from '@/types/toast';

const DISPLAY_MS = 3200;

/** Screens.md Screen 7 — transient, bottom-centre toasts that reuse the verb from the action. */
export function useToasts() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof window.setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, tone: ToastTone = 'success') => {
      const id = crypto.randomUUID();
      setToasts((prev) => [...prev, { id, message, tone }]);
      const timer = window.setTimeout(() => dismissToast(id), DISPLAY_MS);
      timersRef.current.set(id, timer);
    },
    [dismissToast],
  );

  return { toasts, showToast, dismissToast };
}
