import { X } from 'lucide-react';
import { useHub } from '../context/HubContext';

export function ToastHost() {
  const { toasts, dismissToast } = useHub();
  if (toasts.length === 0) return null;

  const toneBorder = {
    info: 'border-slate-200 dark:border-slate-700',
    success: 'border-green-300 dark:border-green-800',
    warning: 'border-amber-300 dark:border-amber-800',
    error: 'border-red-300 dark:border-red-800',
  };
  const toneTitle = {
    info: 'text-slate-900 dark:text-slate-100',
    success: 'text-green-800 dark:text-green-300',
    warning: 'text-amber-800 dark:text-amber-300',
    error: 'text-red-800 dark:text-red-300',
  };

  return (
    <div
      aria-live="polite"
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] sm:bottom-4 right-2 left-2 sm:left-auto sm:right-4 z-50 flex flex-col gap-2 w-auto sm:w-[min(92vw,380px)] pointer-events-none"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto rounded-xl border bg-white dark:bg-slate-900 px-4 py-3 shadow-lg ${toneBorder[t.tone]}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className={`text-sm font-semibold ${toneTitle[t.tone]}`}>{t.title}</p>
              {t.detail && (
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 break-words">
                  {t.detail}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="通知を閉じる"
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
