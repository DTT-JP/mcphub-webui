import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw, Save, Search } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { validateSettingPatch } from '../lib/rules';
import {
  formatSettingChange,
  formatSettingHuman,
  groupVisibleSettings,
  isDangerousSetting,
  settingCategoryLabel,
  settingLimitHint,
  visibleSettings,
} from '../lib/settings';
import type { SettingBound, SettingsMap } from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { Button, ErrorNotice, inputClass, PageHeader, SkeletonRows } from '../components/ui';

export function SettingsView() {
  const { client, pushToast, handleError } = useHub();
  const [settings, setSettings] = useState<SettingsMap>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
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

  const entries = useMemo(() => visibleSettings(settings, filter), [settings, filter]);
  const groups = useMemo(() => groupVisibleSettings(entries), [entries]);
  const deprecatedCount = useMemo(
    () => Object.values(settings).filter((b) => b && b.deprecated === true).length,
    [settings],
  );

  const changeList = useMemo(
    () =>
      Object.entries(patch).map(([key, next]) => {
        const bound = settings[key];
        return {
          key,
          bound,
          from: bound?.value ?? 0,
          to: next,
          dangerous: isDangerousSetting(key, bound),
          text: bound ? formatSettingChange(key, bound, bound.value, next) : `${key}: → ${next}`,
        };
      }),
    [patch, settings],
  );
  const dangerousCount = changeList.filter((c) => c.dangerous).length;

  const requestSave = () => {
    if (!client || dirtyCount === 0 || hasErrors) return;
    setConfirmOpen(true);
  };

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
      setConfirmOpen(false);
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

  const toggleCategory = (category: string) => {
    setCollapsed((prev) => ({ ...prev, [category]: !prev[category] }));
  };

  const humanFor = (key: string, bound: SettingBound) => {
    const raw = draft[key];
    if (raw === undefined || !/^-?\d+$/.test(raw.trim())) return '';
    const num = Number(raw.trim());
    if (!Number.isFinite(num)) return '';
    return formatSettingHuman(num, bound.unit);
  };

  return (
    <div>
      <PageHeader
        title="設定値（settings.json）"
        description="Hub の再起動なしで変更できる上限・タイムアウト設定です。日本語名・説明・単位で確認し、変更前後の差を見てから保存します。"
        actions={
          <>
            <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />再読込
            </Button>
            {dirtyCount > 0 && (
              <Button variant="ghost" onClick={resetDraft}>
                変更を戻す
              </Button>
            )}
            <Button variant="primary" disabled={saving || dirtyCount === 0 || hasErrors} onClick={requestSave}>
              <Save className="w-4 h-4" />
              {saving ? '保存中...' : `変更を確認して保存 (${dirtyCount})`}
            </Button>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            aria-label="設定を検索"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="日本語名・説明・キーで検索（例: ストレージ, 保持期間, oauth）"
            className={`${inputClass} pl-9`}
          />
        </div>
        <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {entries.length} 件表示{deprecatedCount > 0 ? ` · 非推奨 ${deprecatedCount} 件は非表示` : ''}
        </span>
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
        </div>
      )}

      {loading && Object.keys(settings).length === 0 ? (
        <div className="panel rounded-xl overflow-hidden">
          <SkeletonRows rows={6} />
        </div>
      ) : entries.length === 0 ? (
        <div className="panel rounded-xl p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          「{filter}」に一致する設定はありません。
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => {
            const isCollapsed = Boolean(collapsed[group.category]);
            const dirtyInGroup = group.entries.filter((e) => patch[e.key] !== undefined).length;
            return (
              <section key={group.category} className="panel rounded-xl overflow-hidden" aria-label={settingCategoryLabel(group.category)}>
                <button
                  type="button"
                  onClick={() => toggleCategory(group.category)}
                  aria-expanded={!isCollapsed}
                  className="w-full px-5 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <span className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    {group.label}
                    <span className="font-mono text-xs font-normal text-slate-500 dark:text-slate-400">{group.entries.length}</span>
                  </span>
                  {dirtyInGroup > 0 && (
                    <span className="text-xs text-blue-600 dark:text-blue-400 font-medium">変更あり {dirtyInGroup}</span>
                  )}
                </button>
                {!isCollapsed && (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800">
                    {group.entries.map((entry) => {
                      const { key, bound } = entry;
                      const val = draft[key] ?? String(bound.value);
                      const errMsg = errors[key];
                      const isDirty = patch[key] !== undefined;
                      const dangerous = isDangerousSetting(key, bound);
                      const human = humanFor(key, bound);
                      return (
                        <li
                          key={key}
                          className={`px-5 py-4 ${
                            isDirty ? 'bg-blue-50/50 dark:bg-blue-950/20' : ''
                          }`}
                        >
                          <div className="flex flex-col lg:flex-row lg:items-start gap-3">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-1.5">
                                {entry.title}
                                {isDirty && (
                                  <span className="text-[11px] text-blue-600 dark:text-blue-400 font-medium">変更あり</span>
                                )}
                                {dangerous && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[10px] text-amber-800 dark:text-amber-300">
                                    <AlertTriangle className="w-3 h-3" />
                                    影響大
                                  </span>
                                )}
                              </p>
                              {entry.description && (
                                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{entry.description}</p>
                              )}
                              <p className="mt-1 text-[11px] font-mono text-slate-400 dark:text-slate-500 break-all">
                                {key} · 範囲 {formatSettingHuman(bound.min, bound.unit)} 〜 {formatSettingHuman(bound.max, bound.unit)} · 既定{' '}
                                {formatSettingHuman(bound.default, bound.unit)}
                              </p>
                              {settingLimitHint(key, bound) && (
                                <p className="mt-1 text-xs rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-2 py-1 text-amber-800 dark:text-amber-300">
                                  {settingLimitHint(key, bound)}
                                </p>
                              )}
                            </div>
                            <div className="lg:w-[260px] shrink-0">
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  aria-label={`${entry.title}（${key}）`}
                                  value={val}
                                  onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                                  className={`${inputClass} font-mono tabular-nums text-right min-h-[36px] ${
                                    errMsg ? 'border-red-500 dark:border-red-500' : ''
                                  }`}
                                />
                                {entry.unit && (
                                  <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">{entry.unit}</span>
                                )}
                              </div>
                              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 text-right">
                                人間表記: <span className="font-medium text-slate-700 dark:text-slate-300">{human || '—'}</span>
                              </p>
                              {errMsg && <p className="mt-1 text-xs text-red-600 dark:text-red-400 text-right">{errMsg}</p>}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={confirmOpen}
        title={`${dirtyCount} 件の設定を変更しますか？`}
        description={
          <div className="space-y-2">
            {dangerousCount > 0 && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  保持期間・上限などの影響が大きい設定が {dangerousCount} 件含まれています。変更前の値と変更後の値を確認してください。
                </span>
              </div>
            )}
            <ul className="text-left text-xs space-y-1 max-h-64 overflow-y-auto">
              {changeList.map((c) => (
                <li
                  key={c.key}
                  className={`rounded px-2 py-1 font-mono break-all ${
                    c.dangerous
                      ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                      : 'bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span className="font-sans font-medium">{c.bound?.title || c.key}</span>
                  <br />
                  {c.text}
                </li>
              ))}
            </ul>
          </div>
        }
        confirmLabel={saving ? '保存中...' : 'この内容で保存する'}
        busy={saving}
        onConfirm={() => void handleSave()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
