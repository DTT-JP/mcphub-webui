import { useEffect, useRef, useState } from 'react';
import { KeyRound, Lock, Moon, RefreshCw, Sun, Upload } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { getLastProfileId } from '../lib/keystore';
import type { KeyProfile } from '../types/mcphub';
import { Button, Field, inputClass } from './ui';

type AuthTab = 'login' | 'bootstrap' | 'pairing' | 'import';

export function AuthScreen() {
  const {
    profiles,
    profilesLoaded,
    unlockAndLogin,
    registerBootstrap,
    beginPairing,
    checkPairing,
    importBackupJson,
    enterSandbox,
    resolvedDark,
    theme,
    setTheme,
    route,
  } = useHub();

  const [tab, setTab] = useState<AuthTab>('login');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [loginPassphrase, setLoginPassphrase] = useState('');

  // Bootstrap form
  const [bsUrl, setBsUrl] = useState('');
  const [bsName, setBsName] = useState('Web Console');
  const [bsCode, setBsCode] = useState('');
  const [bsPass, setBsPass] = useState('');
  const [bsPass2, setBsPass2] = useState('');

  // Pairing form
  const [prUrl, setPrUrl] = useState('');
  const [prName, setPrName] = useState('Sub Browser');
  const [prPass, setPrPass] = useState('');
  const [prPass2, setPrPass2] = useState('');
  const [pairingActive, setPairingActive] = useState<{
    pairingId: string;
    code: string;
    pollSecret: string;
    hubUrl: string;
    draft: KeyProfile;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!profilesLoaded) return;
    if (profiles.length === 0) {
      setTab((prev) => (prev === 'login' ? 'bootstrap' : prev));
      return;
    }
    const lastId = getLastProfileId();
    const initial = profiles.find((p) => p.id === lastId)?.id ?? profiles[0].id;
    setSelectedProfileId((prev) => (profiles.some((p) => p.id === prev) ? prev : initial));
  }, [profiles, profilesLoaded]);

  // Poll active pairing automatically
  useEffect(() => {
    if (!pairingActive) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (cancelled) return;
      try {
        const res = await checkPairing({
          hubUrl: pairingActive.hubUrl,
          pairingId: pairingActive.pairingId,
          pollSecret: pairingActive.pollSecret,
          draft: pairingActive.draft,
        });
        if (!cancelled && res.completed && res.profile) {
          setPairingActive(null);
          setSelectedProfileId(res.profile.id);
          setTab('login');
        }
      } catch {
        // retry on next tick
      }
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pairingActive, checkPairing]);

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

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (bsPass !== bsPass2) {
      setError('確認用パスフレーズが一致しません。');
      return;
    }
    setBusy(true);
    try {
      await registerBootstrap({ hubUrl: bsUrl, name: bsName, code: bsCode, passphrase: bsPass });
    } catch (err) {
      setError(err instanceof Error ? err.message : '初回登録に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleStartPairing = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (prPass !== prPass2) {
      setError('確認用パスフレーズが一致しません。');
      return;
    }
    setBusy(true);
    try {
      const res = await beginPairing({ hubUrl: prUrl, name: prName, passphrase: prPass });
      setPairingActive({ ...res, hubUrl: res.draft.hubUrl });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ペアリング開始に失敗しました。');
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
      setTab('login');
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
      <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 flex items-center justify-between gap-8">
        <span className="text-base font-semibold tracking-tight whitespace-nowrap shrink-0">MCP Hub</span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={resolvedDark ? 'ライトテーマに切り替え' : 'ダークテーマに切り替え'}
            className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {resolvedDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-[960px] grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Left editorial briefing column */}
          <section className="lg:col-span-5 flex flex-col justify-between py-2">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight leading-tight text-balance text-slate-900 dark:text-slate-100">
                二重署名で守られた MCP Hub 管理コンソール
              </h1>
              <p className="mt-4 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                ECDSA P-256 のクライアント鍵と本人鍵をブラウザ内で生成し、パスフレーズ由来の鍵（PBKDF2 + AES-256-GCM）で暗号化して IndexedDB に保管します。セッショントークンはメモリ上のみに保持されます。
              </p>

              <dl className="mt-8 space-y-4 border-t border-slate-200 dark:border-slate-800 pt-6 text-sm">
                <div>
                  <dt className="font-medium text-slate-900 dark:text-slate-100">Cloudflare Pages ルート配信対応</dt>
                  <dd className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Hub の <span className="font-mono">config/hub.toml</span> にある <span className="font-mono">web_client_url</span> へこのサイトのオリジン（末尾スラッシュなし）を設定してください。
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-slate-900 dark:text-slate-100">OAuth 許可画面リダイレクト</dt>
                  <dd className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    外部 MCP クライアントからの <span className="font-mono">/oauth?request_id=...</span> にそのまま対応します。
                  </dd>
                </div>
              </dl>
            </div>

            <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                実 Hub をまだ用意していない場合は、サンプルデータで全画面を事前確認できます。
              </p>
              <Button variant="secondary" onClick={enterSandbox} className="w-full sm:w-auto">
                ローカル体験モードで開く
              </Button>
            </div>
          </section>

          {/* Right auth panel */}
          <section className="lg:col-span-7 panel rounded-xl p-6 sm:p-8 flex flex-col">
            {isOAuthReturn && (
              <div className="mb-5 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 px-4 py-3 text-xs text-blue-900 dark:text-blue-200">
                OAuth 許可リクエストが待機中です。ログイン完了後に許可画面へ自動で戻ります。
              </div>
            )}

            <div
              role="tablist"
              aria-label="認証方法"
              className="flex flex-wrap gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 mb-6"
            >
              {(
                [
                  { id: 'login', label: `ロック解除 (${profiles.length})` },
                  { id: 'bootstrap', label: '初回登録' },
                  { id: 'pairing', label: '2台目追加' },
                  { id: 'import', label: 'バックアップ読込' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  type="button"
                  aria-selected={tab === t.id}
                  onClick={() => {
                    setTab(t.id);
                    setError(null);
                  }}
                  className={`flex-1 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    tab === t.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {error && (
              <div className="mb-5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-300">
                {error}
              </div>
            )}

            {tab === 'login' && (
              <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
                {profiles.length === 0 ? (
                  <div className="py-8 text-center">
                    <KeyRound className="w-6 h-6 mx-auto text-slate-400" />
                    <p className="mt-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                      保存された鍵プロファイルがありません
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      「初回登録」「2台目追加」または「バックアップ読込」から鍵を準備してください。
                    </p>
                  </div>
                ) : (
                  <>
                    <Field label="接続先クライアントプロファイル" htmlFor="login-profile">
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

            {tab === 'bootstrap' && (
              <form onSubmit={(e) => void handleBootstrap(e)} className="space-y-4">
                <Field label="Hub の URL" htmlFor="bs-url" hint="例: https://hub.example.com（末尾スラッシュなし）">
                  <input
                    id="bs-url"
                    type="url"
                    value={bsUrl}
                    onChange={(e) => setBsUrl(e.target.value)}
                    placeholder="https://hub.example.com"
                    className={inputClass}
                    required
                  />
                </Field>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="クライアント名" htmlFor="bs-name">
                    <input
                      id="bs-name"
                      type="text"
                      value={bsName}
                      onChange={(e) => setBsName(e.target.value)}
                      placeholder="Main Browser"
                      className={inputClass}
                      required
                    />
                  </Field>
                  <Field label="ブートストラップコード" htmlFor="bs-code" hint="mcphub bootstrap の出力値">
                    <input
                      id="bs-code"
                      type="text"
                      value={bsCode}
                      onChange={(e) => setBsCode(e.target.value)}
                      placeholder="一回限りコード"
                      className={`${inputClass} font-mono`}
                      required
                    />
                  </Field>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="鍵保管パスフレーズ（8文字以上）" htmlFor="bs-pass">
                    <input
                      id="bs-pass"
                      type="password"
                      autoComplete="new-password"
                      value={bsPass}
                      onChange={(e) => setBsPass(e.target.value)}
                      className={inputClass}
                      minLength={8}
                      required
                    />
                  </Field>
                  <Field label="パスフレーズ（確認）" htmlFor="bs-pass2">
                    <input
                      id="bs-pass2"
                      type="password"
                      autoComplete="new-password"
                      value={bsPass2}
                      onChange={(e) => setBsPass2(e.target.value)}
                      className={inputClass}
                      minLength={8}
                      required
                    />
                  </Field>
                </div>
                <Button type="submit" variant="primary" className="w-full" disabled={busy}>
                  {busy ? '鍵生成・登録中...' : '鍵ペアを生成して初回登録'}
                </Button>
              </form>
            )}

            {tab === 'pairing' && (
              <div className="space-y-4">
                {pairingActive ? (
                  <div className="space-y-5">
                    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-5 text-center">
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        登録済みのクライアント（Web または hubctl）の「クライアント管理」でこの承認コードを入力してください。
                      </p>
                      <p className="mt-3 text-3xl font-mono font-semibold tracking-widest text-slate-900 dark:text-slate-100 tabular-nums select-all">
                        {pairingActive.code}
                      </p>
                      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        承認を自動確認中...
                      </p>
                    </div>
                    <Button variant="secondary" className="w-full" onClick={() => setPairingActive(null)}>
                      ペアリングをキャンセル
                    </Button>
                  </div>
                ) : (
                  <form onSubmit={(e) => void handleStartPairing(e)} className="space-y-4">
                    <Field label="Hub の URL" htmlFor="pr-url">
                      <input
                        id="pr-url"
                        type="url"
                        value={prUrl}
                        onChange={(e) => setPrUrl(e.target.value)}
                        placeholder="https://hub.example.com"
                        className={inputClass}
                        required
                      />
                    </Field>
                    <Field label="このブラウザのクライアント名" htmlFor="pr-name">
                      <input
                        id="pr-name"
                        type="text"
                        value={prName}
                        onChange={(e) => setPrName(e.target.value)}
                        className={inputClass}
                        required
                      />
                    </Field>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <Field label="鍵保管パスフレーズ（8文字以上）" htmlFor="pr-pass">
                        <input
                          id="pr-pass"
                          type="password"
                          autoComplete="new-password"
                          value={prPass}
                          onChange={(e) => setPrPass(e.target.value)}
                          className={inputClass}
                          minLength={8}
                          required
                        />
                      </Field>
                      <Field label="パスフレーズ（確認）" htmlFor="pr-pass2">
                        <input
                          id="pr-pass2"
                          type="password"
                          autoComplete="new-password"
                          value={prPass2}
                          onChange={(e) => setPrPass2(e.target.value)}
                          className={inputClass}
                          minLength={8}
                          required
                        />
                      </Field>
                    </div>
                    <Button type="submit" variant="primary" className="w-full" disabled={busy}>
                      {busy ? 'ペアリング開始中...' : 'ペアリングコードを発行'}
                    </Button>
                  </form>
                )}
              </div>
            )}

            {tab === 'import' && (
              <div className="space-y-4 py-4">
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  別ブラウザから書き出した暗号化バックアップ（<span className="font-mono text-xs">mcphub-web-key-backup-v1</span> JSON）をこのブラウザの IndexedDB に読み込みます。秘密鍵は暗号化されたまま取り込まれます。
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleImportFile(e)}
                  className="hidden"
                />
                <Button variant="primary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
                  <Upload className="w-4 h-4" />
                  バックアップ JSON を選択
                </Button>
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
