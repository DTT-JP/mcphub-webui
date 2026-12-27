import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { fetchAllLatestAudit, formatDateTime } from '../lib/rules';
import type { AuditEntry } from '../types/mcphub';
import { EntityName } from '../components/EntityName';
import {
  Button,
  EmptyState,
  ErrorNotice,
  inputClass,
  PageHeader,
  SegmentedTabs,
  SkeletonRows,
  StatusText,
} from '../components/ui';

export function AuditView() {
  const { client, resolveEntity } = useHub();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [nextAfter, setNextAfter] = useState(0);
  const [hitCap, setHitCap] = useState(false);
  const [pagesLoaded, setPagesLoaded] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultFilter, setResultFilter] = useState<'all' | 'allowed' | 'denied'>('all');
  const [query, setQuery] = useState('');

  const loadInitial = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAllLatestAudit((after) => client.listAudit(after));
      setEntries(res.items);
      setNextAfter(res.nextAfter);
      setHitCap(res.hitCap);
      setPagesLoaded(res.pagesLoaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : '監査ログの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!client) return;
    setLoadingMore(true);
    try {
      const res = await fetchAllLatestAudit((after) => client.listAudit(after), {
        startAfter: nextAfter,
      });
      if (res.items.length > 0) {
        setEntries((prev) => {
          const bySeq = new Map<number, AuditEntry>();
          for (const item of prev) bySeq.set(item.seq, item);
          for (const item of res.items) bySeq.set(item.seq, item);
          return Array.from(bySeq.values()).sort((a, b) => b.seq - a.seq);
        });
        setNextAfter(res.nextAfter);
        setHitCap(res.hitCap);
        setPagesLoaded((p) => p + res.pagesLoaded);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '追加ログの取得に失敗しました。');
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void loadInitial();
  }, [client]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
        if (resultFilter === 'allowed' && !e.allowed) return false;
        if (resultFilter === 'denied' && e.allowed) return false;
        if (!q) return true;
        const actorName = resolveEntity(e.actor_id).name.toLowerCase();
        const targetName = resolveEntity(e.target).name.toLowerCase();
        return (
          e.action.toLowerCase().includes(q) ||
          e.actor_id.toLowerCase().includes(q) ||
          actorName.includes(q) ||
          e.target.toLowerCase().includes(q) ||
          targetName.includes(q) ||
          e.detail.toLowerCase().includes(q)
        );
      });
  }, [entries, resultFilter, query, resolveEntity]);

  return (
    <div>
      <PageHeader
        title="監査ログ"
        description="起動時に最新ページまで自動取得し、新しい順（seq 降順）で表示します。"
        actions={
          <>
            <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore || loading}>
              {hitCap ? `続きを取得 (after=${nextAfter})` : '新着を確認'}
            </Button>
            <Button variant="secondary" onClick={() => void loadInitial()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              最新まで再読込
            </Button>
          </>
        }
      />

      <div className="mb-5 flex flex-col sm:flex-row sm:items-center gap-3">
        <SegmentedTabs
          ariaLabel="監査結果フィルタ"
          value={resultFilter}
          onChange={setResultFilter}
          options={[
            { value: 'all', label: 'すべて', count: entries.length },
            { value: 'allowed', label: '許可' },
            { value: 'denied', label: '拒否' },
          ]}
        />
        <input
          type="search"
          aria-label="監査ログを検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="操作・主体・対象・詳細を検索"
          className={`${inputClass} sm:max-w-xs`}
        />
        {!loading && entries.length > 0 && (
          <p className="text-xs text-slate-500 dark:text-slate-400 sm:ml-auto font-mono tabular-nums">
            最新 seq #{entries[0]?.seq ?? 0}（{pagesLoaded} ページ取得{hitCap ? '・上限到達' : ''}）
          </p>
        )}
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="監査ログの取得に失敗しました" detail={error} onRetry={() => void loadInitial()} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {loading ? (
          <SkeletonRows rows={6} />
        ) : filtered.length === 0 ? (
          <EmptyState title="条件に一致するログはありません" description="フィルタを解除するか、新着ログを取得してください。" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-3 font-medium">seq</th>
                  <th className="px-4 py-3 font-medium">時刻</th>
                  <th className="px-4 py-3 font-medium">操作</th>
                  <th className="px-4 py-3 font-medium">主体</th>
                  <th className="px-4 py-3 font-medium">対象</th>
                  <th className="px-4 py-3 font-medium">詳細</th>
                  <th className="px-4 py-3 font-medium text-right">結果</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((row) => (
                  <tr key={row.seq} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {row.seq}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(row.at)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {row.action}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      <EntityName id={row.actor_id} />
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 max-w-[200px]">
                      <EntityName id={row.target} />
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-400 max-w-[260px] truncate">
                      {row.detail || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <StatusText tone={row.allowed ? 'ok' : 'error'}>
                        {row.allowed ? '許可' : '拒否'}
                      </StatusText>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
