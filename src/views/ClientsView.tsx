import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDateTime } from '../lib/rules';
import type { ClientInfo } from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import { Button, EmptyState, ErrorNotice, Field, inputClass, PageHeader, SkeletonRows } from '../components/ui';

export function ClientsView() {
  const { client, activeProfile, refreshDirectory, pushToast, handleError } = useHub();
  const [clients, setClients] = useState<ClientInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [approving, setApproving] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ClientInfo | null>(null);
  const [revoking, setRevoking] = useState(false);

  const load = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      setClients(await client.listClients());
      void refreshDirectory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'クライアント一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [client]);

  const handleApprovePairing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !pairCode.trim()) return;
    setApproving(true);
    try {
      await client.approvePairing(pairCode.trim());
      setPairCode('');
      pushToast({ tone: 'success', title: '2台目クライアントのペアリングを承認しました' });
      await load();
    } catch (err) {
      handleError(err);
    } finally {
      setApproving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!client || !revokeTarget) return;
    setRevoking(true);
    try {
      await client.revokeClient(revokeTarget.id);
      setRevokeTarget(null);
      pushToast({ tone: 'info', title: 'クライアントを失効させました' });
      await load();
    } catch (err) {
      handleError(err);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="クライアント管理"
        description="登録済みの持ち主クライアント（Web ブラウザ・hubctl）の管理と、2台目以降のペアリング承認を行います。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      <form onSubmit={(e) => void handleApprovePairing(e)} className="panel rounded-xl p-6 mb-6 flex flex-col sm:flex-row sm:items-end gap-4">
        <div className="flex-1">
          <Field
            label="2台目クライアントのペアリング承認コード"
            htmlFor="pairing-code-input"
            hint="新しいブラウザや hubctl が表示した承認コードを入力します。"
          >
            <input
              id="pairing-code-input"
              type="text"
              value={pairCode}
              onChange={(e) => setPairCode(e.target.value)}
              placeholder="例: AB12-CD34"
              className={`${inputClass} font-mono`}
              required
            />
          </Field>
        </div>
        <Button type="submit" variant="primary" disabled={approving || !pairCode.trim()}>
          {approving ? '承認中...' : 'ペアリングを承認'}
        </Button>
      </form>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load()} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {loading ? (
          <SkeletonRows rows={3} />
        ) : clients.length === 0 ? (
          <EmptyState title="登録済みクライアントはありません" description="ペアリングされた端末がここに表示されます。" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-5 py-3 font-medium">クライアント名</th>
                  <th className="px-4 py-3 font-medium">ID</th>
                  <th className="px-4 py-3 font-medium">登録日時</th>
                  <th className="px-5 py-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {clients.map((c) => {
                  const isCurrent = activeProfile?.clientId === c.id;
                  return (
                    <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-medium text-slate-900 dark:text-slate-100">
                        <EntityName id={c.id} fallback={c.name} />
                        {isCurrent && (
                          <span className="ml-2 text-xs font-normal text-blue-600 dark:text-blue-400">
                            現在の端末
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{c.id}</td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(c.created_at)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Button size="sm" variant="secondary" onClick={() => setRevokeTarget(c)}>
                          失効
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title="クライアントを失効させますか？"
        description={`「${revokeTarget?.name ?? ''}」(${revokeTarget?.id ?? ''}) の鍵は無効化され、再登録しない限りログインできなくなります。`}
        confirmLabel="失効する"
        danger
        busy={revoking}
        onConfirm={() => void handleConfirmRevoke()}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}
