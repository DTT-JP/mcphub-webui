import { useEffect, useMemo, useRef, useState } from 'react';
import { OctagonAlert, RefreshCw } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { formatDateTime } from '../lib/rules';
import { getRouteParam } from '../lib/route';
import { ALL_PERMISSIONS, type StopEntry, type StopScope } from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import { RefLink } from '../components/RefLink';
import { Button, EmptyState, ErrorNotice, Field, inputClass, PageHeader, SkeletonRows } from '../components/ui';

const SCOPE_LABELS: Record<StopScope, string> = {
  all: '全体',
  principal: '主体別（AI）',
  device: 'PC別',
  permission: '権限別',
};

export function StopsView() {
  const { client, route, allPrincipals, refreshBadges, formatEntityLabel, pushToast, handleError } = useHub();
  const [stops, setStops] = useState<StopEntry[] | null>(null);
  const stopsRef = useRef<StopEntry[] | null>(null);
  stopsRef.current = stops;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scope, setScope] = useState<StopScope>('all');
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [releaseTarget, setReleaseTarget] = useState<StopEntry | null>(null);
  const [releasing, setReleasing] = useState(false);

  const focusStopId = getRouteParam(route.search, 'stop');
  const principals = allPrincipals;

  // stale-while-revalidate: only stops are refetched; principals come from the cached directory.
  const load = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (!stopsRef.current) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const st = await client.listStops(opts);
      setStops(st);
      void refreshBadges();
    } catch (err) {
      setError(err instanceof Error ? err.message : '緊急停止一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // #19: partial refresh of the stops list only when a `stop` event arrives.
  useLiveEvents({
    events: ['stop', 'badges'],
    reload: () => {
      void load({ skipCache: true });
    },
  });

  useEffect(() => {
    if (!focusStopId) return;
    const el = document.getElementById(`stop-${focusStopId}`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusStopId, stops]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client) return;
    if (scope !== 'all' && !target.trim()) {
      pushToast({ tone: 'warning', title: '停止対象を指定してください' });
      return;
    }
    if (scope === 'device' && !principals.some((p) => p.id === target.trim() && p.kind === 'device')) {
      pushToast({ tone: 'warning', title: 'PC別の停止には登録済みの PC 主体を指定してください' });
      return;
    }
    if (scope === 'principal' && !principals.some((p) => p.id === target.trim())) {
      pushToast({ tone: 'warning', title: '主体別の停止には登録済みの主体を指定してください' });
      return;
    }
    if (scope === 'permission' && !(ALL_PERMISSIONS as readonly string[]).includes(target.trim())) {
      pushToast({ tone: 'warning', title: '権限別の停止には既知の権限名を指定してください' });
      return;
    }
    setSubmitting(true);
    try {
      const created = await client.addStop({
        scope,
        target: scope === 'all' ? undefined : target.trim(),
        reason: reason.trim() || undefined,
      });
      setReason('');
      setTarget('');
      setStops((prev) => (prev ? [created, ...prev] : [created]));
      pushToast({ tone: 'warning', title: '緊急停止を有効化しました', detail: SCOPE_LABELS[scope] });
      void refreshBadges();
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmRelease = async () => {
    if (!client || !releaseTarget) return;
    setReleasing(true);
    try {
      await client.deleteStop(releaseTarget.id);
      const removedId = releaseTarget.id;
      setReleaseTarget(null);
      setStops((prev) => (prev ? prev.filter((s) => s.id !== removedId) : prev));
      pushToast({ tone: 'success', title: '緊急停止を解除しました' });
      void refreshBadges();
    } catch (err) {
      handleError(err);
    } finally {
      setReleasing(false);
    }
  };

  const targetOptions = useMemo(
    () =>
      scope === 'principal'
        ? principals.filter((p) => p.kind === 'ai' || p.kind === 'human')
        : scope === 'device'
          ? principals.filter((p) => p.kind === 'device')
          : [],
    [principals, scope],
  );

  const list = stops ?? [];
  const initialLoading = loading && !stops;

  return (
    <div>
      <PageHeader
        title="緊急停止（キルスイッチ）"
        description="全体・AI主体別・PC別・権限別に即時停止します。解除には本人鍵の署名が必要です。"
        actions={
          <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading || refreshing}>
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      <form onSubmit={(e) => void handleAdd(e)} className="panel rounded-xl p-6 mb-6 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">新しい緊急停止を追加</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Field label="停止範囲" htmlFor="stop-scope">
            <select
              id="stop-scope"
              value={scope}
              onChange={(e) => {
                setScope(e.target.value as StopScope);
                setTarget('');
              }}
              className={inputClass}
            >
              <option value="all">全体（all）</option>
              <option value="principal">主体別（principal）</option>
              <option value="device">PC別（device）</option>
              <option value="permission">権限別（permission）</option>
            </select>
          </Field>

          {scope !== 'all' && (
            <Field label="対象" htmlFor="stop-target">
              {scope === 'permission' ? (
                <select
                  id="stop-target"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  className={`${inputClass} font-mono`}
                  required
                >
                  <option value="">権限を選択...</option>
                  {ALL_PERMISSIONS.map((perm) => (
                    <option key={perm} value={perm}>
                      {perm}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  id="stop-target"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  className={inputClass}
                  required
                >
                  <option value="">対象を選択...</option>
                  {targetOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}

          <Field label="理由（任意）" htmlFor="stop-reason">
            <input
              id="stop-reason"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例: 不審な動作の確認中"
              className={inputClass}
            />
          </Field>
        </div>

        <div className="flex justify-end">
          <Button type="submit" variant="danger" disabled={submitting}>
            <OctagonAlert className="w-4 h-4" />
            {submitting ? '適用中...' : '停止を発動'}
          </Button>
        </div>
      </form>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            適用中の停止ルール ({list.length})
          </h2>
        </div>
        {initialLoading ? (
          <SkeletonRows rows={3} />
        ) : list.length === 0 ? (
          <EmptyState
            title="現在、緊急停止は適用されていません"
            description="すべて通常ルール（権限付与・承認・表札）に従って稼働しています。"
          />
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {list.map((st) => (
              <li
                key={st.id}
                id={`stop-${st.id}`}
                className={`px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  st.id === focusStopId ? 'bg-blue-50/60 dark:bg-blue-950/20 ring-2 ring-inset ring-blue-400/60' : ''
                }`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-red-700 dark:text-red-400">
                    {SCOPE_LABELS[st.scope]}
                    {st.target ? (
                      <>
                        {' · '}
                        {st.scope === 'permission' ? (
                          <span className="font-mono">{st.target}</span>
                        ) : (
                          <RefLink
                            type={st.scope === 'device' ? 'device' : 'principal'}
                            id={st.target}
                            showTypeBadge={false}
                            showCopy={false}
                          />
                        )}
                      </>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                    {st.reason || '理由なし'}
                    {st.created_at && (
                      <>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatDateTime(st.created_at)}</span>
                      </>
                    )}
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setReleaseTarget(st)}>
                  停止を解除
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmModal
        open={Boolean(releaseTarget)}
        title="緊急停止を解除しますか？"
        description={`対象: ${releaseTarget ? `${SCOPE_LABELS[releaseTarget.scope]}${releaseTarget.target ? ` (${releaseTarget.scope === 'permission' ? releaseTarget.target : formatEntityLabel(releaseTarget.target)})` : ''}` : ''}。解除は本人鍵の署名付きで監査ログに記録されます。`}
        confirmLabel="解除する"
        danger
        busy={releasing}
        onConfirm={() => void handleConfirmRelease()}
        onCancel={() => setReleaseTarget(null)}
      />
    </div>
  );
}
