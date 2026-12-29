import { useState } from 'react';
import { Lock, LogOut } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDurationSec } from '../lib/rules';
import { Button, Field, inputClass } from './ui';

export function LockOverlay() {
  const {
    activeProfile,
    isSandbox,
    lockReason,
    lockedWipeLeftSec,
    unlockScreen,
    lockSession,
  } = useHub();

  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reasonText =
    lockReason === 'idle'
      ? '一定時間操作がなかったため、画面をロックしました。'
      : lockReason === 'max_age'
        ? '最後の本人確認から上限時間が経過したため、画面をロックしました。'
        : '画面を手動ロックしました。';

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await unlockScreen(isSandbox ? undefined : passphrase);
      setPassphrase('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ロック解除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="lock-screen-title"
      className="fixed inset-0 h-[100dvh] max-h-[100dvh] z-50 flex items-center justify-center bg-slate-100 dark:bg-slate-950 p-0 sm:p-4"
    >
      <form
        onSubmit={(e) => void onSubmit(e)}
        className="panel w-full h-full max-w-none rounded-none border-0 p-5 flex flex-col justify-center overflow-y-auto pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:h-auto sm:max-w-md sm:rounded-2xl sm:border sm:p-7 sm:shadow-xl sm:pb-7 space-y-5"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/50 p-2.5 text-amber-600 dark:text-amber-400 shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1
              id="lock-screen-title"
              className="text-lg font-semibold text-slate-900 dark:text-slate-100"
            >
              画面ロック中
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{reasonText}</p>
            {activeProfile && (
              <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                {activeProfile.name} · {activeProfile.hubUrl}
              </p>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          あと{' '}
          <span className="font-mono font-semibold tabular-nums">
            {formatDurationSec(lockedWipeLeftSec)}
          </span>{' '}
          でメモリ上の鍵とトークンを完全消去し、ログアウトします。
        </div>

        {!isSandbox ? (
          <Field label="鍵保管パスフレーズ" htmlFor="unlock-passphrase" error={error ?? undefined}>
            <input
              id="unlock-passphrase"
              type="password"
              autoFocus
              autoComplete="current-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="パスフレーズを入力して再開"
              className={inputClass}
            />
          </Field>
        ) : (
          error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => void lockSession({ callLogout: true })}
          >
            <LogOut className="w-4 h-4" />
            今すぐ完全ログアウト
          </Button>
          <Button type="submit" variant="primary" disabled={busy || (!isSandbox && !passphrase)}>
            {busy ? '確認中...' : isSandbox ? 'ロック解除（体験）' : 'ロック解除'}
          </Button>
        </div>
      </form>
    </div>
  );
}
