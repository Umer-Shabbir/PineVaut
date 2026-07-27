export type ToastTone = 'success' | 'danger' | 'neutral';

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}
