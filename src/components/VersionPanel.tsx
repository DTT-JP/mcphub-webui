import { RefreshCw } from 'lucide-react';
import { useHub } from '../context/HubContext';
import {
  evaluateVersionStatus,
  formatVersionLabel,
  getWebuiVersion,
  normalizeVersion,
  pickAgentVersion,
  type VersionStatus,
} from '../lib/version';
import type { DeviceInfo, HubMeta } from '../types/mcphub';
import { Button } from './ui';

interface VersionRow {
  key: string;
  label: string;
  version: string;
  floor?: string;
  status: VersionStatus;
  note?: string;
}

/** Builds the Hub / WebUI / hubctl / Agent comparison rows (#20). Pure for tests. */
export function buildVersionRows(meta: HubMeta | null, webuiVersion: string, devices: DeviceInfo[]): VersionRow[] {
  const rows: VersionRow[] = [];
  const hubVersion = normalizeVersion(meta?.version || '');
  rows.push({
    key: 'hub',
    label: 'Hub',
    version: hubVersion,
    floor: meta?.min_webui_version,
    status: hubVersion ? 'ok' : 'missing',
    note: meta?.api_version ? `API ${meta.api_version}` : undefined,
  });
  rows.push({
    key: 'webui',
    label: 'WebUI',
    version: normalizeVersion(webuiVersion),
    floor: meta?.min_webui_version,
    status: evaluateVersionStatus(webuiVersion, meta?.min_webui_version),
    note: 'このブラウザのビルド',
  });
  rows.push({
    key: 'hubctl',
    label: 'hubctl',
    version: '',
    floor: meta?.min_hubctl_version,
    status: 'unknown',
    note: '版は Hub から取得できないため「—」表示',
  });
  for (const d of devices) {
    const v = pickAgentVersion(d);
    rows.push({
      key: `agent:${d.id}`,
      label: `Agent · ${d.name}`,
      version: v,
      floor: meta?.min_agent_version,
      status: evaluateVersionStatus(v, meta?.min_agent_version),
      note: d.online === false ? 'オフライン' : undefined,
    });
  }
  return rows;
}

export function VersionPanel({ devices = [] }: { devices?: DeviceInfo[] }) {
  const { hubMeta, refreshMeta } = useHub();
  const webuiVersion = getWebuiVersion();
  const rows = buildVersionRows(hubMeta, webuiVersion, devices);
  const webuiRow = rows.find((r) => r.key === 'webui');
  const compatNotice = webuiRow?.status === 'below';

  return (
    <section className="panel rounded-xl overflow-hidden" aria-label="バージョン比較">
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">バージョン比較</h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            互換下限（Hub の /api/v1/meta）より古いものだけを赤で表示します。hubctl の版は取得できない場合は「—」です。
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void refreshMeta()}>
          <RefreshCw className="w-3.5 h-3.5" />
          版を再取得
        </Button>
      </div>
      {compatNotice && (
        <div className="px-5 py-3 bg-red-50 dark:bg-red-950/40 border-b border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-200">
          互換性の注意: この WebUI（v{webuiVersion}）は Hub が示す互換下限（v{hubMeta?.min_webui_version}）より古いです。最新の WebUI を読み込んでください。
        </div>
      )}
      <div className="overflow-x-auto mobile-cards">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
              <th className="px-5 py-2.5 font-medium">コンポーネント</th>
              <th className="px-4 py-2.5 font-medium">版</th>
              <th className="px-4 py-2.5 font-medium">互換下限</th>
              <th className="px-4 py-2.5 font-medium">状態</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {rows.map((row) => {
              const isBelow = row.status === 'below';
              return (
                <tr key={row.key} className={isBelow ? 'bg-red-50/70 dark:bg-red-950/20' : undefined}>
                  <td className="px-5 py-2.5 text-xs text-slate-800 dark:text-slate-200">
                    <span className="font-medium">{row.label}</span>
                    {row.note && <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">{row.note}</span>}
                  </td>
                  <td
                    className={`px-4 py-2.5 font-mono text-xs tabular-nums whitespace-nowrap ${
                      isBelow ? 'text-red-700 dark:text-red-300 font-semibold' : 'text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {row.version ? formatVersionLabel(row.key === 'hub' ? 'Hub' : row.key === 'webui' ? 'WebUI' : row.key === 'hubctl' ? 'hubctl' : 'Agent', row.version) : '—'}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {row.floor ? `v${normalizeVersion(row.floor)}` : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-xs whitespace-nowrap">
                    {row.status === 'below' ? (
                      <span className="text-red-700 dark:text-red-300 font-semibold">互換下限より古い</span>
                    ) : row.status === 'ok' ? (
                      <span className="text-emerald-700 dark:text-emerald-300">OK</span>
                    ) : row.status === 'missing' ? (
                      <span className="text-slate-500 dark:text-slate-400">版情報なし</span>
                    ) : (
                      <span className="text-slate-500 dark:text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
