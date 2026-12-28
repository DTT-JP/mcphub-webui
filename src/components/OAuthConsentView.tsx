import { useEffect, useState } from 'react';
import { ExternalLink, ShieldCheck } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDateTime, getOAuthRedirectUri, isCimdClientId, isSafeRedirectUrl } from '../lib/rules';
import type { OAuthRequestDetail } from '../types/mcphub';
import { Button, ErrorNotice, PageHeader, SkeletonRows } from './ui';

export function OAuthConsentView() {
  const { client, route, navigate, pushToast, handleError } = useHub();
  const params = new URLSearchParams(route.search);
  const requestId = params.get('request_id') || '';

  const [detail, setDetail] = useState<OAuthRequestDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [redirectResult, setRedirectResult] = useState<string | null>(null);
  const [grantedPrincipalId, setGrantedPrincipalId] = useState<string | null>(null);

  const load = async () => {
    if (!client || !requestId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await client.getOAuthRequest(requestId);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OAuth リクエストの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [client, requestId]);

  const decide = async (decision: 'allow' | 'deny') => {
    if (!client || !requestId) return;
    setDeciding(true);
    try {
      const res = await client.decideOAuth(requestId, decision);
      // mcphub v0.1.6+ returns {"redirect_uri": "...", "principal_id": "..."}.
      // The old code read `redirect_url`, which was undefined and tripped the scheme guard.
      const redirectUri = getOAuthRedirectUri(res);
      if (!redirectUri || !isSafeRedirectUrl(redirectUri)) {
        throw new Error('返却されたリダイレクト先 URL のスキームが安全ではないため遷移を中止しました。');
      }
      setRedirectResult(redirectUri);
      setGrantedPrincipalId(res.principal_id ?? null);
      pushToast({
        tone: decision === 'allow' ? 'success' : 'info',
        title: decision === 'allow' ? 'OAuth 接続を許可しました' : 'OAuth 接続を拒否しました',
      });
      if (!client.isSandbox) {
        window.location.assign(redirectUri);
      }
    } catch (err) {
      handleError(err, 'OAuth 判定の送信に失敗しました');
    } finally {
      setDeciding(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="OAuth アクセス許可"
        description="外部 MCP クライアントからの認可リクエストを確認し、本人鍵の署名で許可または拒否します。"
      />

      {!requestId ? (
        <ErrorNotice
          title="request_id が指定されていません"
          detail="Hub の /authorize からリダイレクトされた URL（/oauth?request_id=...）で開いてください。"
        />
      ) : loading ? (
        <div className="panel rounded-xl">
          <SkeletonRows rows={3} />
        </div>
      ) : error ? (
        <ErrorNotice title="リクエストを取得できませんでした" detail={error} onRetry={() => void load()} />
      ) : detail ? (
        <div className="panel rounded-xl p-6 space-y-6">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-blue-50 dark:bg-blue-950/60 p-2 text-blue-600 dark:text-blue-400 shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {detail.client_name}
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {isCimdClientId(detail.client_id)
                  ? 'Client ID Metadata Document (CIMD URL) クライアント'
                  : '登録済み OAuth クライアント'}
              </p>
            </div>
          </div>

          <dl className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800 text-sm">
            <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
              <dt className="text-slate-500 dark:text-slate-400">クライアント ID</dt>
              <dd className="sm:col-span-2 font-mono text-xs break-all text-slate-900 dark:text-slate-100">
                {detail.client_id}
              </dd>
            </div>
            <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
              <dt className="text-slate-500 dark:text-slate-400">リダイレクト先</dt>
              <dd className="sm:col-span-2 font-mono text-xs break-all text-slate-900 dark:text-slate-100">
                {detail.redirect_uri}
              </dd>
            </div>
            <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
              <dt className="text-slate-500 dark:text-slate-400">有効期限</dt>
              <dd className="sm:col-span-2 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100">
                {formatDateTime(detail.expires_at)}
              </dd>
            </div>
          </dl>

          {!isSafeRedirectUrl(detail.redirect_uri) && (
            <ErrorNotice
              title="リダイレクト先 URL のスキームに注意"
              detail="https:// またはループバック（http://127.0.0.1 / localhost）以外の URL へは許可できません。"
            />
          )}

          {redirectResult ? (
            <div className="rounded-lg border border-green-200 dark:border-green-900/60 bg-green-50/70 dark:bg-green-950/30 p-4 space-y-2">
              <p className="text-sm font-medium text-green-900 dark:text-green-200">
                判定が完了しました。
              </p>
              <p className="text-xs font-mono break-all text-green-800 dark:text-green-300">
                {redirectResult}
              </p>
              {grantedPrincipalId && (
                <p className="text-xs font-mono text-green-800 dark:text-green-300">
                  紐付け主体 (principal_id): {grantedPrincipalId}
                </p>
              )}
              <div className="flex flex-wrap gap-2 pt-2">
                <Button size="sm" variant="secondary" onClick={() => navigate('/')}>
                  概要に戻る
                </Button>
                <a
                  href={redirectResult}
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  リダイレクト先を開く
                </a>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="secondary" disabled={deciding} onClick={() => void decide('deny')}>
                拒否する
              </Button>
              <Button
                variant="primary"
                disabled={deciding || !isSafeRedirectUrl(detail.redirect_uri)}
                onClick={() => void decide('allow')}
              >
                {deciding ? '署名・送信中...' : 'アクセスを許可する'}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
