import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Button } from './ui';

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel = '実行する',
  cancelLabel = 'キャンセル',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      className="fixed inset-0 h-[100dvh] max-h-[100dvh] z-50 flex items-center justify-center bg-slate-950/50 p-0 sm:p-4 backdrop-blur-[1px]"
    >
      <div className="panel w-full h-full max-w-none rounded-none border-0 p-5 overflow-y-auto pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:h-auto sm:max-w-md sm:rounded-xl sm:border sm:p-6 sm:shadow-xl sm:pb-6">
        <h2
          id="confirm-modal-title"
          className="text-base font-semibold text-slate-900 dark:text-slate-100"
        >
          {title}
        </h2>
        <div className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
          {description}
        </div>
        <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} disabled={busy}>
            {busy ? '処理中...' : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
