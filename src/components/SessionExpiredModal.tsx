import { LogIn, ShieldAlert } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { Button } from './ui';

/**
 * Re-login prompt shown when the Hub rejects a session with 401 (#3).
 * Closing the dialog keeps the screen but any further call re-opens it.
 */
export function SessionExpiredModal() {
  const { sessionExpired, acknowledgeSessionExpired, lockSession, isAuthenticated } = useHub();
  if (!sessionExpired || !isAuthenticated) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-expired-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]"
    >
      <div className="panel rounded-xl w-full max-w-md p-6 shadow-xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-amber-50 dark:bg-amber-950/60 p-2 text-amber-600 dark:text-amber-400 shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 id="session-expired-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              セッションの有効期限が切れました
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Hub から 401（認証エラー）が返りました。再ログインしてください。
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={acknowledgeSessionExpired}>
            あとで
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void lockSession({ callLogout: false, silent: true });
            }}
          >
            <LogIn className="w-4 h-4" />
            再ログイン
          </Button>
        </div>
      </div>
    </div>
  );
}
