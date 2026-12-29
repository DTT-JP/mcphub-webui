import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { Button, Field, inputClass } from './ui';

export function ReauthModal() {
  const { pendingReauth, confirmReauth, cancelReauth, isSandbox } = useHub();
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!pendingReauth.open) return null;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await confirmReauth(isSandbox ? undefined : passphrase);
      setPassphrase('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '再認証に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="reauth-modal-title"
      className="fixed inset-0 h-[100dvh] max-h-[100dvh] z-50 flex items-center justify-center bg-slate-950/60 p-0 sm:p-4 backdrop-blur-[1px]"
    >
      <form
        onSubmit={(e) => void onSubmit(e)}
        className="panel w-full h-full max-w-none rounded-none border-0 p-5 overflow-y-auto pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:h-auto sm:max-w-md sm:rounded-xl sm:border sm:p-6 sm:shadow-xl sm:pb-6"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-blue-50 dark:bg-blue-950/60 p-2 text-blue-600 dark:text-blue-400 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 id="reauth-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              本人確認（再認証）
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {pendingReauth.reason || '本人鍵の署名で再認証ウィンドウ（reauth_valid_sec）を更新します。'}
            </p>
          </div>
        </div>

        {!isSandbox && (
          <div className="mt-5">
            <Field label="鍵保管パスフレーズ" htmlFor="reauth-passphrase" error={error ?? undefined}>
              <input
                id="reauth-passphrase"
                type="password"
                autoFocus
                autoComplete="current-password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="パスフレーズを入力"
                className={inputClass}
              />
            </Field>
          </div>
        )}

        {isSandbox && error && (
          <p className="mt-4 text-xs text-red-600 dark:text-red-400">{error}</p>
        )}

        <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
          <Button variant="secondary" onClick={cancelReauth} disabled={busy}>
            キャンセル
          </Button>
          <Button type="submit" variant="primary" disabled={busy || (!isSandbox && !passphrase)}>
            {busy ? '署名・送信中...' : '再認証する'}
          </Button>
        </div>
      </form>
    </div>
  );
}
