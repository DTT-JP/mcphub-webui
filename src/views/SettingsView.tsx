import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Save } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { validateSettingPatch } from '../lib/rules';
import type { SettingsMap } from '../types/mcphub';
import { Button, ErrorNotice, inputClass, PageHeader, SkeletonRows } from '../components/ui';

export function SettingsView() {
  const { client, pushToast, handleError } = useHub();
  const [settings, setSettings] = useState<SettingsMap>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (opts?: { skipCache?: boolean; silent?: boolean }) => {
    if (!client) return;
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const data = await client.getSettings(opts);
      setSettings(data);
      // Keep unsaved edits when a live `settings` event arrives; otherwise sync the draft.
      if (dirtyRef.current === 0) {
        const nextDraft: Record<string, string> = {};
        for (const [k, b] of Object.entries(data)) {
          nextDraft[k] = String(b.value);
        }
        setDraft(nextDraft);
      }
    } catch (err) {
      if (!opts?.silent) setError(err instanceof Error ? err.message : '設定値の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const { patch, errors } = useMemo(() => validateSettingPatch(settings, draft), [settings, draft]);
  const dirtyCount = Object.keys(patch).length;
  const hasErrors = Object.keys(errors).length > 0;
  const dirtyRef = useRef(0);
  dirtyRef.current = dirtyCount;

  // #19: live update on the `settings` domain event (skipCache).
  useLiveEvents({
    events: ['settings'],
    reload: () => {
      void load({ skipCache: true, silent: true });
    },
  });

  const keys = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return Object.keys(settings)
      .sort()
      .filter((k) => !q || k.toLowerCase().includes(q));
  }, [settings, filter]);

  const handleSave = async () => {
    if (!client || dirtyCount === 0 || hasErrors) return;
    setSaving(true);
    try {
      const updated = await client.putSettings(patch);
      setSettings(updated);
      const nextDraft: Record<string, string> = {};
      for (const [k, b] of Object.entries(updated)) {
        nextDraft[k] = String(b.value);
      }
      setDraft(nextDraft);
      pushToast({
        tone: 'success',
        title: `${dirtyCount} 件の設定を更新しました`,
        detail: '再起動なしで即時反映されています。',
      });
    } catch (err) {
      handleError(err);
    } finally {
      setSaving(false);
    }
  };

  const resetDraft = () => {
    const nextDraft: Record<string, string> = {};
    for (const [k, b] of Object.entries(settings)) {
      nextDraft[k] = String(b.value);
    }
    setDraft(nextDraft);
  };

  return (
    <div>
      <PageHeader
        title="設定値（settings.json）"
        description="Hub の再起動なしで変更できる上限・タイムアウト設定です。変更したキーのみ本人鍵署名付きで送信します。"
        actions={
          <>
            <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              再読込
            </Button>
            {dirtyCount > 0 && (
              <Button variant="ghost" onClick={resetDraft}>
                変更を戻す
              </Button>
            )}
            <Button
              variant="primary"
              disabled={saving || dirtyCount === 0 || hasErrors}
              onClick={() => void handleSave()}
            >
              <Save className="w-4 h-4" />
              {saving ? '保存中...' : `変更を保存 (${dirtyCount})`}
            </Button>
          </>
        }
      />

      <div className="mb-5">
        <input
          type="search"
          aria-label="設定キーを検索"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="キー名で絞り込み（例: reauth, oauth, upload, cimd）"
          className={`${inputClass} max-w-md`}
        />
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {loading ? (
          <SkeletonRows rows={6} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-5 py-3 font-medium">キー</th>
                  <th className="px-4 py-3 font-medium">許容範囲</th>
                  <th className="px-4 py-3 font-medium text-right">既定値</th>
                  <th className="px-5 py-3 font-medium text-right w-[220px]">現在値</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {keys.map((key) => {
                  const b = settings[key];
                  const val = draft[key] ?? String(b.value);
                  const errMsg = errors[key];
                  const isDirty = patch[key] !== undefined;
                  return (
                    <tr
                      key={key}
                      className={isDirty ? 'bg-blue-50/50 dark:bg-blue-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}
                    >
                      <td className="px-5 py-3 font-mono text-xs text-slate-900 dark:text-slate-100">
                        {key}
                        {isDirty && (
                          <span className="ml-2 text-blue-600 dark:text-blue-400 font-sans">変更あり</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {b.min.toLocaleString()} 〜 {b.max.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-right text-slate-500 dark:text-slate-400">
                        {b.default.toLocaleString()}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label={key}
                          value={val}
                          onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                          className={`${inputClass} font-mono tabular-nums text-right min-h-[36px] ${
                            errMsg ? 'border-red-500 dark:border-red-500' : ''
                          }`}
                        />
                        {errMsg && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errMsg}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
