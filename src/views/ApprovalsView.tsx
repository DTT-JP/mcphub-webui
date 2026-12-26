import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDateTime } from '../lib/rules';
import type { ApprovalItem } from '../types/mcphub';
import { EntityName } from '../components/EntityName';
import {
  Button,
  EmptyState,
  ErrorNotice,
  PageHeader,
  SegmentedTabs,
  SkeletonRows,
  StatusText,
} from '../components/ui';

export function ApprovalsView() {
  const { client, refreshBadges, pushToast, handleError } = useHub();
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [ttlChoice, setTtlChoice] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const list = await client.listApprovals();
      setItems(list);
      await refreshBadges();
    } catch (err) {
      setError(err instanceof Error ? err.message : '承認待ち一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [client]);

  const decide = async (id: string, decision: 'allow' | 'deny') => {
    if (!client) return;
    setBusyId(id);
    try {
      const rawSec = ttlChoice[id] || '0';
      const validSec = decision === 'allow' && Number(rawSec) > 0 ? Number(rawSec) : undefined;
      await client.decideApproval(id, decision, validSec);
      pushToast({
        tone: decision === 'allow' ? 'success' : 'info',
        title: decision === 'allow' ? '承認しました' : '拒否しました',
        detail: validSec ? `有効期限 ${validSec}秒` : '今回のみ',
      });
      await load();
    } catch (err) {
      handleError(err);
    } finally {
      setBusyId(null);
    }
  };

  const pendingCount = items.filter((i) => i.state === 'pending').length;
  const visible = filter === 'pending' ? items.filter((i) => i.state === 'pending') : items;

  return (
    <div>
      <PageHeader
        title="承認待ち"
        description="承認必須の操作（cmd.admin・file.delete など）に対し、今回だけ許可・期限付き許可・拒否を実行します。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      <div className="mb-5">
        <SegmentedTabs
          ariaLabel="承認状態フィルタ"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'pending', label: '待機中', count: pendingCount },
            { value: 'all', label: 'すべて', count: items.length },
          ]}
        />
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load()} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {loading ? (
          <SkeletonRows rows={4} />
        ) : visible.length === 0 ? (
          <EmptyState
            title="該当する承認リクエストはありません"
            description="承認が必要な操作が AI またはエージェントから届くとここに表示されます。"
          />
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {visible.map((item) => {
              const isPending = item.state === 'pending';
              const tone =
                item.state === 'allowed' ? 'ok' : item.state === 'denied' ? 'error' : 'warn';
              const label =
                item.state === 'allowed' ? '許可済' : item.state === 'denied' ? '拒否済' : '承認待ち';
              return (
                <li key={item.id} className="p-5 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <StatusText tone={tone}>{label}</StatusText>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{item.id}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{item.permissions.join(', ')}</span>
                    </div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 break-words">
                      {item.summary}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span>
                        依頼元: <EntityName id={item.requester_id} />
                      </span>
                      {item.device_id && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            PC: <EntityName id={item.device_id} />
                          </span>
                        </>
                      )}
                      {item.file_id && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            ファイル: <EntityName id={item.file_id} />
                          </span>
                        </>
                      )}
                      {item.path && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">パス: {item.path}</span>
                        </>
                      )}
                      {item.expires_at && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">期限: {formatDateTime(item.expires_at)}</span>
                        </>
                      )}
                    </p>
                  </div>

                  {isPending && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        aria-label={`${item.id} の許可期間`}
                        value={ttlChoice[item.id] ?? '0'}
                        onChange={(e) => setTtlChoice((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] min-w-[140px] shrink-0"
                      >
                        <option value="0">今回だけ許可</option>
                        <option value="300">5分間有効</option>
                        <option value="1800">30分間有効</option>
                        <option value="3600">1時間有効</option>
                        <option value="86400">24時間有効</option>
                      </select>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyId === item.id}
                        onClick={() => void decide(item.id, 'deny')}
                      >
                        拒否
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busyId === item.id}
                        onClick={() => void decide(item.id, 'allow')}
                      >
                        許可
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
