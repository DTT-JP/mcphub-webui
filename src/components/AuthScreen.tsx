import { useEffect, useRef, useState } from 'react';
import { KeyRound, Lock, Moon, RefreshCw, Sun, Upload, UserPlus } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { getLastProfileId } from '../lib/keystore';
import { formatDurationSec } from '../lib/rules';
import type { KeyProfile } from '../types/mcphub';
import { Button, Field, inputClass } from './ui';

type AuthMode = 'login' | 'register';

/** Default pairing code lifetime (mcphub pairing_code_sec default = 600s). */
const PAIRING_CODE_TTL_SEC = 600;

export function AuthScreen() {
  const {
    profiles,
    profilesLoaded,
    unlockAndLogin,
    beginPairing,
    checkPairing,
    importBackupJson,
    resolvedDark,
    theme,
    setTheme,
    route,
  } = useHub();

  const [mode, setMode] = useState<AuthMode>('login');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [loginPassphrase, setLoginPassphrase] = useState('');

  // Registration (pairing) form — the only client onboarding path (bootstrap is gone).
  const [regUrl, setRegUrl] = useState('');
  const [regName, setRegName] = useState('Web Console');
  const [regPass, setRegPass] = useState('');
  const [regPass2, setRegPass2] = useState('');
  const [pairingActive, setPairingActive] = useState<{
    pairingId: string;
    code: string;
    pollSecret: string;
    hubUrl: string;
    draft: KeyProfile;
    passphrase: string;
    startedAt: number;
  } | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initialModeSetRef = useRef(false);

  useEffect(() => {
    if (!profilesLoaded) return;
    if (!initialModeSetRef.current) {
      initialModeSetRef.current = true;
      setMode(profiles.length === 0 ? 'register' : 'login');
    }
    if (profiles.length === 0) {
      setSelectedProfileId('');
      return;
    }
    const lastId = getLastProfileId();
    const initial = profiles.find((p) => p.id === lastId)?.id ?? profiles[0].id;
    setSelectedProfileId((prev) => (profiles.some((p) => p.id === prev) ? prev : initial));
  }, [profiles, profilesLoaded]);

  // Countdown clock for the pairing code expiry.
  useEffect(() => {
    if (!pairingActive) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pairingActive]);

  const pairingLeftSec = pairingActive
    ? Math.max(0, PAIRING_CODE_TTL_SEC - Math.floor((nowMs - pairingActive.startedAt) / 1000))
    : 0;
  const pairingExpired = Boolean(pairingActive) && pairingLeftSec <= 0;

  // Poll active pairing every 3 seconds; approval saves the key and logs in automatically.
  useEffect(() => {
    if (!pairingActive || pairingExpired) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (cancelled) return;
      try {
        const res = await checkPairing({
          hubUrl: pairingActive.hubUrl,
          pairingId: pairingActive.pairingId,
          pollSecret: pairingActive.pollSecret,
          draft: pairingActive.draft,
          passphrase: pairingActive.passphrase,
        });
        if (!cancelled && res.completed && res.profile) {
          setPairingActive(null);
          setPairingError(null);
          setRegPass('');
          setRegPass2('');
        }
      } catch (err) {
        if (!cancelled) {
          setPairingError(err instanceof Error ? err.message : '承認待ちの確認に失敗しました。');
        }
      }
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pairingActive, pairingExpired, checkPairing]);

  const isOAuthReturn = route.path === '/oauth' && route.search.includes('request_id=');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await unlockAndLogin(selectedProfileId, loginPassphrase);
      setLoginPassphrase('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ログインに失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleStartPairing = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setPairingError(null);
    if (regPass !== regPass2) {
      setError('確認用パスフレーズが一致しません。');
      return;
    }
    setBusy(true);
    try {
      const res = await beginPairing({ hubUrl: regUrl, name: regName, passphrase: regPass });
      const startedAt = Date.now();
      setNowMs(startedAt);
      setPairingActive({ ...res, hubUrl: res.draft.hubUrl, passphrase: regPass, startedAt });
    } catch (err) {
      setError(err instanceof Error ? err.message : '登録（ペアリング）の開始に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const text = await file.text();
      const prof = await importBackupJson(text);
      setSelectedProfileId(prof.id);
      setMode('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'バックアップ読み込みに失敗しました。');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const toggleTheme = () => {
    const next = theme === 'system' ? (resolvedDark ? 'light' : 'dark') : theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 flex items-center justify-between gap-4">
        <span className="text-base font-semibold tracking-tight whitespace-nowrap shrink-0">MCP Hub</span>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={resolvedDark ? 'ライトテーマに切り替え' : 'ダークテーマに切り替え'}
          className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
        >
          {resolvedDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <section className="w-full max-w-md panel rounded-xl p-6 sm:p-7 flex flex-col min-w-0">
          {isOAuthReturn && (
            <p className="mb-4 text-xs text-blue-800 dark:text-blue-300">OAuth 許可リクエスト待機中</p>
          )}

          {/* Entry choices: ロック解除 / 登録 (backup restore is the small corner link below) */}
          <div
            role="tablist"
            aria-label="入口"
            className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 mb-6"
          >
            {(
              [
                { id: 'login', label: 'ロック解除', icon: <Lock className="w-3.5 h-3.5" /> },
                { id: 'register', label: '登録', icon: <UserPlus className="w-3.5 h-3.5" /> },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={mode === t.id}
                onClick={() => {
                  setMode(t.id);
                  setError(null);
                  setPairingError(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === t.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>

          {error && (
            <div className="mb-5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-300 break-words">
              {error}
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
              {profiles.length === 0 ? (
                <div className="py-6 text-center">
                  <KeyRound className="w-6 h-6 mx-auto text-slate-400" />
                  <p className="mt-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                    保存されたプロファイルがありません
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    初めて使う場合は「登録」から端末を登録してください。
                  </p>
                  <Button type="button" variant="primary" className="mt-4" onClick={() => setMode('register')}>
                    <UserPlus className="w-4 h-4" />
                    登録へ
                  </Button>
                </div>
              ) : (
                <>
                  <Field label="プロファイル" htmlFor="login-profile">
                    <select
                      id="login-profile"
                      value={selectedProfileId}
                      onChange={(e) => setSelectedProfileId(e.target.value)}
                      className={inputClass}
                    >
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} — {p.hubUrl} ({p.clientId})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field
                    label="鍵保管パスフレーズ"
                    htmlFor="login-passphrase"
                    hint="復号した秘密鍵でチャレンジに二重署名し、セッションを取得します。"
                  >
                    <input
                      id="login-passphrase"
                      type="password"
                      autoComplete="current-password"
                      value={loginPassphrase}
                      onChange={(e) => setLoginPassphrase(e.target.value)}
                      placeholder="パスフレーズを入力"
                      className={inputClass}
                      required
                    />
                  </Field>
                  <Button type="submit" variant="primary" className="w-full" disabled={busy || !selectedProfileId}>
                    <Lock className="w-4 h-4" />
                    {busy ? '復号・署名・ログイン中...' : 'ロック解除してログイン'}
                  </Button>
                </>
              )}
            </form>
          )}

          {mode === 'register' && (
            <div className="space-y-4">
              {pairingActive ? (
                <div className="space-y-4">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-5 text-center">
                    <p className="text-xs text-slate-500 dark:text-slate-400">この登録コードをサーバーで承認してください</p>
                    <p className="mt-3 text-3xl font-mono font-semibold tracking-widest text-slate-900 dark:text-slate-100 tabular-nums select-all break-all">
                      {pairingActive.code}
                    </p>
                    <p className="mt-3 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                      {pairingExpired
                        ? 'コードの有効期限が切れました。登録をやり直してください。'
                        : `残り時間 ${formatDurationSec(pairingLeftSec)}`}
                    </p>
                    {!pairingExpired && (
                      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        承認待ち…
                      </p>
                    )}
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 space-y-1">
                    <p>
                      1 台目はサーバーで{' '}
                      <code className="font-mono break-all">mcphub pair {pairingActive.code}</code>、
                      2 台目以降は既存の WebUI /{' '}
                      <code className="font-mono break-all">hubctl approve {pairingActive.code}</code>{' '}
                      で承認します。
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">
                      承認されると自動でログインします。ブートストラップは受け付けません。
                    </p>
                  </div>
                  {pairingError && (
                    <p className="text-xs text-red-600 dark:text-red-400 break-words">{pairingError}</p>
                  )}
                  <Button
                    variant="secondary"
                    className="w-full"
                    onClick={() => {
                      setPairingActive(null);
                      setPairingError(null);
                    }}
                  >
                    登録をやり直す
                  </Button>
                </div>
              ) : (
                <form onSubmit={(e) => void handleStartPairing(e)} className="space-y-4">
                  <Field label="Hub の URL" htmlFor="reg-url" hint="例: https://hub.example.com（末尾スラッシュなし）">
                    <input
                      id="reg-url"
                      type="url"
                      value={regUrl}
                      onChange={(e) => setRegUrl(e.target.value)}
                      placeholder="https://hub.example.com"
                      className={inputClass}
                      required
                    />
                  </Field>
                  <Field label="この端末の名前" htmlFor="reg-name">
                    <input
                      id="reg-name"
                      type="text"
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      placeholder="Web Console"
                      className={inputClass}
                      required
                    />
                  </Field>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Field label="鍵保管パスフレーズ（8文字以上）" htmlFor="reg-pass">
                      <input
                        id="reg-pass"
                        type="password"
                        autoComplete="new-password"
                        value={regPass}
                        onChange={(e) => setRegPass(e.target.value)}
                        className={inputClass}
                        minLength={8}
                        required
                      />
                    </Field>
                    <Field label="パスフレーズ（確認）" htmlFor="reg-pass2">
                      <input
                        id="reg-pass2"
                        type="password"
                        autoComplete="new-password"
                        value={regPass2}
                        onChange={(e) => setRegPass2(e.target.value)}
                        className={inputClass}
                        minLength={8}
                        required
                      />
                    </Field>
                  </div>
                  <Button type="submit" variant="primary" className="w-full" disabled={busy}>
                    {busy ? '鍵生成・コード発行中...' : '鍵ペアを生成して登録コードを発行'}
                  </Button>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    クライアント鍵と本人鍵をブラウザ内で生成し、パスフレーズ由来の鍵で暗号化して保存します。
                  </p>
                </form>
              )}
            </div>
          )}
        </section>
      </main>

      {/* Small backup restore entry tucked into the corner */}
      <div className="px-4 pb-4 flex justify-end">
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          onChange={(e) => void handleImportFile(e)}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 disabled:opacity-50 transition-colors"
        >
          <Upload className="w-3 h-3" />
          バックアップから復元
        </button>
      </div>
    </div>
  );
}
