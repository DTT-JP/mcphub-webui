import { formatInputActionSummary, formatWindowLabel } from '../lib/rules';

export interface ActionDetailBlockProps {
  /** Exact command line text awaiting approval / executed. */
  command?: string | null;
  /** Server-generated summary of the payload. */
  payloadSummary?: string | null;
  /** Structured payload (window_input actions[], command metadata, coordinates, keys ...). */
  actionDetail?: unknown;
  cwd?: string | null;
  shell?: string | null;
  timeoutSec?: number | null;
  elevated?: boolean | null;
  windowTitle?: string | null;
  windowId?: string | null;
  /** Application/process name paired with the title (#22). */
  app?: string | null;
  className?: string;
}

/**
 * Renders the concrete details of a command or key/mouse input request in a readable,
 * scannable block: exact command line in a code block, formatted input action summary
 * (左クリック (540, 320) → キー送信: Ctrl+C ...), and metadata (cwd / shell / timeout / admin / window).
 */
export function ActionDetailBlock({
  command,
  payloadSummary,
  actionDetail,
  cwd,
  shell,
  timeoutSec,
  elevated,
  windowTitle,
  windowId,
  app,
  className = '',
}: ActionDetailBlockProps) {
  const rec =
    actionDetail && typeof actionDetail === 'object' && !Array.isArray(actionDetail)
      ? (actionDetail as Record<string, unknown>)
      : null;

  const cmdRaw =
    (command ?? '').trim() ||
    (typeof rec?.command === 'string' ? rec.command.trim() : '') ||
    (typeof rec?.cmd === 'string' ? rec.cmd.trim() : '');
  const args = Array.isArray(rec?.args) ? rec!.args.map(String) : [];
  const fullCommand =
    cmdRaw && args.length > 0 && !cmdRaw.includes(args.join(' ')) ? `${cmdRaw} ${args.join(' ')}` : cmdRaw;

  const cwdVal = (cwd ?? '').trim() || (typeof rec?.cwd === 'string' ? rec.cwd.trim() : '');
  const shellVal = (shell ?? '').trim() || (typeof rec?.shell === 'string' ? rec.shell.trim() : '');
  const timeoutVal =
    typeof timeoutSec === 'number'
      ? timeoutSec
      : typeof rec?.timeout_sec === 'number'
        ? rec.timeout_sec
        : undefined;
  const elevatedVal = typeof elevated === 'boolean' ? elevated : typeof rec?.elevated === 'boolean' ? rec.elevated : undefined;
  const winTitle =
    (windowTitle ?? '').trim() ||
    (typeof rec?.window_title === 'string' ? rec.window_title.trim() : '') ||
    (typeof rec?.title === 'string' ? rec.title.trim() : '');
  const winId = (windowId ?? '').trim() || (typeof rec?.window_id === 'string' ? rec.window_id.trim() : '');
  const winApp =
    (app ?? '').trim() ||
    (typeof rec?.app === 'string' ? rec.app.trim() : '') ||
    (typeof rec?.process === 'string' ? rec.process.trim() : '');

  const inputSummary = fullCommand
    ? ''
    : (payloadSummary ?? '').trim() || formatInputActionSummary(actionDetail);

  const meta: string[] = [];
  const winLabel = formatWindowLabel(winId, winTitle, winApp);
  if (winLabel) meta.push(winLabel.startsWith('ウィンドウID ') ? winLabel : `ウィンドウ: ${winLabel}`);
  if (cwdVal) meta.push(`作業ディレクトリ: ${cwdVal}`);
  if (shellVal) meta.push(`シェル: ${shellVal}`);
  if (timeoutVal !== undefined) meta.push(`タイムアウト: ${timeoutVal}秒`);
  if (elevatedVal !== undefined) meta.push(`管理者権限: ${elevatedVal ? 'あり（elevated）' : 'なし'}`);
  if (args.length > 0) meta.push(`引数: ${args.join(' ')}`);

  const showRawJson = !fullCommand && !inputSummary && actionDetail != null;
  if (!fullCommand && !inputSummary && meta.length === 0 && !showRawJson) return null;

  return (
    <div className={`rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-1.5 ${className}`}>
      {fullCommand && (
        <pre className="rounded-md bg-slate-950 text-slate-100 p-2.5 text-xs font-mono whitespace-pre-wrap break-all overflow-x-auto">
          {fullCommand}
        </pre>
      )}
      {inputSummary && (
        <p className="text-xs font-mono text-slate-800 dark:text-slate-200 break-words">{inputSummary}</p>
      )}
      {meta.length > 0 && (
        <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">{meta.join(' · ')}</p>
      )}
      {showRawJson && (
        <pre className="rounded-md bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-all overflow-x-auto max-h-48">
          {JSON.stringify(actionDetail, null, 2)}
        </pre>
      )}
    </div>
  );
}
