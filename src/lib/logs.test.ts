import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOG_KIND_GROUPS,
  auditActionKind,
  buildLogDrawerModel,
  buildLogsApiQuery,
  compareLogItems,
  decodeLogCursor,
  defaultLogFilters,
  describeActionDetailLines,
  encodeLogCursor,
  filterLogItems,
  filterLogsByPeriod,
  findLogByFocus,
  focusForItem,
  isLogItemBeforeCursor,
  isLogNoise,
  logItemCursor,
  logKindGroupForKind,
  logKindLabel,
  logKindMatchesGroup,
  logsKindsForGroup,
  mergeLogItems,
  mergeLogResponses,
  normalizeUnifiedLogItem,
  parseLogFocus,
  resolveLogKindGroup,
  unifiedLogFromAudit,
  unifiedLogFromJobEvent,
  unifiedLogFromScreenLog,
  upsertLiveLogItem,
} from './logs';
import { SandboxHubClient } from './sandbox';
import type { AuditEntry, ScreenLogItem, UnifiedLogItem, UnifiedLogListResponse } from '../types/mcphub';

const AT = '2026-12-29T01:00:00.000Z';

function auditRow(seq: number, atIso: string, over: Partial<AuditEntry> = {}): AuditEntry {
  return {
    seq,
    at: atIso,
    actor_id: 'p_ai',
    action: 'mail.send',
    target: 'm_1',
    allowed: true,
    detail: 'subject="hi"',
    ...over,
  };
}

function screenRow(seq: number, atIso: string, over: Partial<ScreenLogItem> = {}): ScreenLogItem {
  return {
    seq,
    id: `slog_${seq}`,
    at: atIso,
    actor_id: 'p_ai',
    actor_kind: 'ai',
    device_id: 'dev_1',
    window_id: 'hwnd_1',
    window_title: 'VSCode',
    app: 'Code',
    capture_id: 'cap_1',
    action: 'click',
    payload_summary: '左クリック (10, 20)',
    has_image: false,
    size: 0,
    ...over,
  };
}

test('#8 kind groups: 8 filter options and URL aliases', () => {
  assert.deepEqual(
    LOG_KIND_GROUPS.map((g) => g.label),
    ['すべて', 'PC操作', 'コマンド', 'メール・掲示板', 'ファイル', '承認・停止', 'セキュリティ', '管理・設定'],
  );
  assert.equal(resolveLogKindGroup('op').value, 'op');
  assert.equal(resolveLogKindGroup('mail').value, 'comm');
  // legacy `?kind=call` bookmark from Hub <= v0.2.2 still resolves to the comm group
  assert.equal(resolveLogKindGroup('call').value, 'comm');
  assert.equal(resolveLogKindGroup('board').value, 'comm');
  assert.equal(resolveLogKindGroup('approval').value, 'approval_stop');
  assert.equal(resolveLogKindGroup('stop').value, 'approval_stop');
  assert.equal(resolveLogKindGroup('bogus').value, 'all');
  assert.equal(resolveLogKindGroup('').value, 'all');
  assert.equal(logKindGroupForKind('command'), 'command');
  assert.equal(logKindGroupForKind('mail'), 'comm');
  assert.equal(logKindGroupForKind('stop'), 'approval_stop');
  assert.equal(logKindGroupForKind('mystery'), 'admin');
  assert.equal(logKindMatchesGroup('mail', 'comm'), true);
  assert.equal(logKindMatchesGroup('mail', 'file'), false);
  assert.equal(logKindMatchesGroup('anything', 'all'), true);
  assert.equal(logKindLabel('command'), 'コマンド');
  assert.equal(logKindLabel('xx'), 'xx');
});

test('#8 audit action kind mirrors Hub auditLogKind()', () => {
  assert.equal(auditActionKind('job.command'), 'command');
  assert.equal(auditActionKind('mail.send'), 'mail');
  // mcphub v0.2.3 #67 removed the `call` kind: stale call.* rows fall through to 'admin' like the Hub.
  assert.equal(auditActionKind('call.create'), 'admin');
  assert.equal(auditActionKind('board.post.create'), 'board');
  assert.equal(auditActionKind('file.upload'), 'file');
  assert.equal(auditActionKind('approval.allow'), 'approval');
  assert.equal(auditActionKind('stop.create'), 'stop');
  assert.equal(auditActionKind('auth.login'), 'security');
  assert.equal(auditActionKind('token.revoke'), 'security');
  assert.equal(auditActionKind('job.cancel'), 'op');
  assert.equal(auditActionKind('screenshot.live'), 'op');
  assert.equal(auditActionKind('settings.update'), 'admin');
  // legacy sandbox names
  assert.equal(auditActionKind('cmd.run'), 'command');
  assert.equal(auditActionKind('screen.capture'), 'op');
  assert.equal(auditActionKind('input.control'), 'op');
});

test('#8 normalizeUnifiedLogItem fills defaults for Hub rows (audit + op + image + ref)', () => {
  const audit = normalizeUnifiedLogItem({
    id: 'audit:12',
    seq: 12,
    at: AT,
    source: 'audit',
    kind: 'approval',
    summary: '承認依頼 — cmd',
    actor_id: 'p_ai',
    actor_name: 'Claude',
    allowed: false,
    read: false,
    action: 'approval.request',
    target: 'apr_1',
    ref: { type: 'approval', id: 'apr_1', exists: true, label: 'cmd.run', route: '/approvals?approval=apr_1' },
    detail: { text: 'cmd.run on dev_1', action: 'approval.request', target: 'apr_1' },
    image: null,
    cursor: 'lcur_abc',
  });
  assert.equal(audit.id, 'audit:12');
  assert.equal(audit.kind, 'approval');
  assert.equal(audit.allowed, false);
  assert.equal(audit.has_image, false);
  assert.equal(audit.ref?.label, 'cmd.run');
  assert.equal(audit.detail?.text, 'cmd.run on dev_1');
  assert.equal(audit.cursor, 'lcur_abc');

  const op = normalizeUnifiedLogItem({
    id: 'slog_9',
    seq: 9,
    at: AT,
    source: 'op',
    kind: 'op',
    summary: '画面撮影',
    actor_id: 'p_ai',
    device_id: 'dev_1',
    device_name: 'PC-1',
    window_id: 'hwnd_2',
    window_title: 'メモ帳',
    app: 'notepad',
    allowed: true,
    detail: { action_detail: { action: 'click', at: { x: 1, y: 2 } }, payload_summary: '左クリック (1, 2)' },
    image: { url: '/api/admin/screen/logs/slog_9/image', mime: 'image/png', width: 1280, height: 720 },
    has_image: true,
  });
  assert.equal(op.has_image, true);
  assert.equal(op.image?.width, 1280);
  assert.equal(op.window_label, 'メモ帳（notepad） #hwnd_2');
  assert.equal(op.window_label, 'メモ帳（notepad） #hwnd_2');
  // missing summary falls back to payload/action description
  const noSummary = normalizeUnifiedLogItem({ id: 'slog_10', seq: 10, at: AT, source: 'op', action: 'screenshot', window_id: 'screen' });
  assert.equal(noSummary.kind, 'op');
  assert.equal(noSummary.summary, '画面撮影 (主モニタ全体)');
  assert.equal(noSummary.window_label, '主モニタ全体');
  // has_image true without image url derives the Hub image endpoint
  const imgOnly = normalizeUnifiedLogItem({ id: 'slog_11', seq: 11, at: AT, source: 'op', action: 'screenshot', has_image: true });
  assert.equal(imgOnly.image?.url, '/api/admin/screen/logs/slog_11/image');
});

test('#8 unifiedLogFromAudit / unifiedLogFromScreenLog / unifiedLogFromJobEvent', () => {
  const a = unifiedLogFromAudit(auditRow(5, AT, { allowed: false, detail: '{"k":1}' }));
  assert.equal(a.id, 'audit:5');
  assert.equal(a.source, 'audit');
  assert.equal(a.kind, 'mail');
  assert.equal(a.summary, 'メール送信（拒否）');
  assert.equal(a.allowed, false);
  assert.equal(a.detail?.text, '{"k":1}');
  assert.equal(a.ref?.id, 'm_1');

  const s = unifiedLogFromScreenLog(screenRow(3, AT, { has_image: true, width: 800, height: 600, mime: 'image/png' }));
  assert.equal(s.id, 'slog_3');
  assert.equal(s.source, 'op');
  assert.equal(s.kind, 'op');
  assert.equal(s.summary, '左クリック (10, 20)');
  assert.equal(s.has_image, true);
  assert.equal(s.image?.url, '/api/admin/screen/logs/slog_3/image');
  assert.equal(s.window_label, 'VSCode（Code） #hwnd_1');

  const cmd = unifiedLogFromScreenLog(screenRow(4, AT, { action: 'command', payload_summary: undefined, command: 'dir /s' }));
  assert.equal(cmd.kind, 'command');
  assert.equal(cmd.summary, 'dir /s');
  assert.equal(cmd.detail?.command, 'dir /s');
  // command rows lift command/cwd/elevated from action_detail (legacy/sandbox row shape)
  const lifted = unifiedLogFromScreenLog(
    screenRow(6, AT, {
      action: 'command',
      payload_summary: undefined,
      command: undefined,
      action_detail: { command: 'git status', cwd: 'C:\\work', elevated: true },
    }),
  );
  assert.equal(lifted.summary, 'git status');
  assert.equal(lifted.detail?.command, 'git status');
  assert.equal(lifted.detail?.cwd, 'C:\\work');
  assert.equal(lifted.detail?.elevated, true);

  const job = unifiedLogFromJobEvent({
    id: 'job_1',
    kind: 'command',
    state: 'succeeded',
    at: AT,
    device_id: 'dev_1',
    requester_id: 'owner_01',
    command: 'go test ./...',
    cwd: 'C:\\work',
    elevated: true,
    exit_code: 0,
  });
  assert.ok(job);
  assert.equal(job?.id, 'job:job_1');
  assert.equal(job?.kind, 'command');
  assert.equal(job?.summary, 'go test ./...');
  assert.equal(job?.detail?.exit_code, 0);
  assert.equal(job?.job_id, 'job_1');
  assert.equal(job?.ref?.type, 'job');
  assert.equal(unifiedLogFromJobEvent(null), null);
  assert.equal(unifiedLogFromJobEvent({ state: 'running' }), null);
});

test('#8 ordering, merge and live upsert dedupe by id (audit before op at equal time)', () => {
  const auditT = unifiedLogFromAudit(auditRow(10, AT));
  const opT = unifiedLogFromScreenLog(screenRow(99, AT));
  assert.equal(compareLogItems(auditT, opT) < 0, true, 'audit ranks before op at the same timestamp');
  const older = unifiedLogFromAudit(auditRow(2, '2026-12-28T23:00:00.000Z'));
  const merged = mergeLogItems([older, opT], [auditT, older]);
  assert.deepEqual(
    merged.map((m) => m.id),
    ['audit:10', 'slog_99', 'audit:2'],
  );

  const withLive = upsertLiveLogItem(merged, unifiedLogFromAudit(auditRow(11, '2026-12-29T01:05:00.000Z')));
  assert.equal(withLive[0].id, 'audit:11');
  // duplicate id is ignored
  const dup = upsertLiveLogItem(withLive, unifiedLogFromAudit(auditRow(11, '2026-12-29T01:05:00.000Z')));
  assert.equal(dup, withLive);
  // a job event never duplicates an existing row that already references the job
  const withJobRef = mergeLogItems(withLive, [
    normalizeUnifiedLogItem({ id: 'slog_j', seq: 50, at: AT, source: 'op', kind: 'command', action: 'command', job_id: 'job_9' }),
  ]);
  const jobEv = unifiedLogFromJobEvent({ id: 'job_9', state: 'running', at: AT, command: 'whoami' });
  assert.ok(jobEv);
  const afterJob = upsertLiveLogItem(withJobRef, jobEv!);
  assert.equal(afterJob.length, withJobRef.length);
  // but an unseen job is prepended
  const jobEv2 = unifiedLogFromJobEvent({ id: 'job_10', state: 'queued', at: '2026-12-29T02:00:00.000Z', command: 'hostname' });
  assert.equal(upsertLiveLogItem(withJobRef, jobEv2!)[0].id, 'job:job_10');
});

test('#8 composite cursor encode/decode and "before" comparison', () => {
  const cur = encodeLogCursor(1766966400, 'audit', 42);
  assert.ok(cur.startsWith('lcur_'));
  assert.deepEqual(decodeLogCursor(cur), { atSec: 1766966400, source: 'audit', seq: 42 });
  assert.equal(decodeLogCursor('garbage'), null);
  assert.equal(decodeLogCursor(''), null);
  const iso = new Date(1766966400 * 1000).toISOString();
  const older = unifiedLogFromScreenLog(screenRow(7, new Date((1766966400 - 10) * 1000).toISOString()));
  const sameTimeNewerSeq = unifiedLogFromAudit(auditRow(43, iso));
  const sameTimeLowerSeq = unifiedLogFromAudit(auditRow(41, iso));
  const opSameTime = unifiedLogFromScreenLog(screenRow(999, iso));
  const c = decodeLogCursor(cur)!;
  assert.equal(isLogItemBeforeCursor(older, c), true);
  assert.equal(isLogItemBeforeCursor(sameTimeNewerSeq, c), false);
  assert.equal(isLogItemBeforeCursor(sameTimeLowerSeq, c), true);
  assert.equal(isLogItemBeforeCursor(opSameTime, c), true, 'op sorts after audit at the same time');
  assert.equal(logItemCursor(opSameTime)?.startsWith('lcur_'), true);
  const explicit: UnifiedLogItem = { ...opSameTime, cursor: 'lcur_xyz' };
  assert.equal(logItemCursor(explicit), 'lcur_xyz');
});

test('#8 buildLogsApiQuery maps filters to Hub query params; multi-kind groups', () => {
  const q = buildLogsApiQuery(
    { kindGroup: 'comm', result: 'denied', actor: ' p_ai ', q: ' cmd ', hideNoise: true, limit: 50, before: 'lcur_1' },
    'mail',
  );
  assert.deepEqual(q, { kind: 'mail', limit: 50, result: 'fail', actor: 'p_ai', q: 'cmd', before: 'lcur_1', include_read: false });
  const q2 = buildLogsApiQuery({ kindGroup: 'all', result: 'allowed', actor: '', q: '', hideNoise: false, limit: 20 }, 'all');
  assert.deepEqual(q2, { kind: 'all', limit: 20, result: 'ok' });
  assert.deepEqual(logsKindsForGroup('comm'), ['mail', 'board']);
  assert.deepEqual(logsKindsForGroup('approval_stop'), ['approval', 'stop']);
  assert.deepEqual(logsKindsForGroup('all'), ['all']);
});

test('#8 mergeLogResponses merges multi-kind pages, dedupes and derives next_before', () => {
  const mk = (items: UnifiedLogItem[], has_more: boolean): UnifiedLogListResponse => ({ items, has_more });
  const a = unifiedLogFromAudit(auditRow(1, '2026-12-29T00:01:00.000Z'));
  const b = unifiedLogFromAudit(auditRow(2, '2026-12-29T00:03:00.000Z'));
  const c = unifiedLogFromScreenLog(screenRow(5, '2026-12-29T00:02:00.000Z'));
  const merged = mergeLogResponses([mk([a, b], true), mk([c, b], false)], 2);
  assert.deepEqual(
    merged.items.map((x) => x.id),
    ['audit:2', 'slog_5'],
  );
  assert.equal(merged.hasMore, true);
  assert.equal(merged.nextBefore, logItemCursor(c));
});

test('#8 filterLogItems: kind group, result, actor, device, q, period, hideNoise', () => {
  const rows: UnifiedLogItem[] = mergeLogItems([
    unifiedLogFromAudit(auditRow(1, '2026-12-28T23:30:00.000Z', { action: 'mail.send', target: 'm_1', detail: 'hello world' })),
    unifiedLogFromAudit(auditRow(2, '2026-12-29T00:30:00.000Z', { action: 'admin.mail.list', target: '', detail: '', read: true })),
    unifiedLogFromAudit(auditRow(3, '2026-12-29T00:40:00.000Z', { action: 'approval.deny', target: 'apr_1', allowed: false, detail: 'denied by owner' })),
    unifiedLogFromScreenLog(screenRow(4, '2026-12-29T00:50:00.000Z', { device_id: 'dev_2', payload_summary: 'キー送信 Ctrl+C' })),
    unifiedLogFromScreenLog(screenRow(5, '2026-12-29T00:55:00.000Z', { action: 'command', payload_summary: undefined, command: 'git status' })),
  ]);
  const def = defaultLogFilters();
  assert.equal(def.hideNoise, true);
  // default hides read-only noise
  assert.deepEqual(filterLogItems(rows, def).map((r) => r.id), ['slog_5', 'slog_4', 'audit:3', 'audit:1']);
  assert.equal(filterLogItems(rows, { ...def, hideNoise: false }).length, 5);
  assert.equal(isLogNoise(rows.find((r) => r.id === 'audit:2')!), true);
  // kind group
  assert.deepEqual(filterLogItems(rows, { ...def, kindGroup: 'comm' }).map((r) => r.id), ['audit:1']);
  assert.deepEqual(filterLogItems(rows, { ...def, kindGroup: 'approval_stop' }).map((r) => r.id), ['audit:3']);
  assert.deepEqual(filterLogItems(rows, { ...def, kindGroup: 'command' }).map((r) => r.id), ['slog_5']);
  // result
  assert.deepEqual(filterLogItems(rows, { ...def, result: 'denied' }).map((r) => r.id), ['audit:3']);
  assert.ok(!filterLogItems(rows, { ...def, result: 'allowed' }).some((r) => r.id === 'audit:3'));
  // actor id and name
  assert.equal(filterLogItems(rows, { ...def, actor: 'p_ai' }).length, 4);
  assert.equal(filterLogItems(rows, { ...def, actor: 'nobody' }).length, 0);
  // device
  assert.deepEqual(filterLogItems(rows, { ...def, deviceId: 'dev_2' }).map((r) => r.id), ['slog_4']);
  // q (command / payload / detail)
  assert.deepEqual(filterLogItems(rows, { ...def, q: 'GIT' }).map((r) => r.id), ['slog_5']);
  assert.deepEqual(filterLogItems(rows, { ...def, q: 'ctrl+c' }).map((r) => r.id), ['slog_4']);
  assert.deepEqual(filterLogItems(rows, { ...def, q: 'hello world' }).map((r) => r.id), ['audit:1']);
  // period inclusive date bounds (local dates)
  const day1 = new Date('2026-12-28T23:30:00.000Z');
  const y = day1.getFullYear();
  const m = String(day1.getMonth() + 1).padStart(2, '0');
  const d = String(day1.getDate()).padStart(2, '0');
  const key = `${y}-${m}-${d}`;
  const period = filterLogsByPeriod(rows, key, key);
  assert.ok(period.some((r) => r.id === 'audit:1'));
  assert.ok(period.every((r) => r.at.startsWith('2026-12-28') || day1.getDate() !== 28));
  assert.equal(filterLogsByPeriod(rows, '2099-01-01', '').length, 0);
});

test('#8 describeActionDetailLines flattens actions[] and buildLogDrawerModel extracts command metadata', () => {
  const lines = describeActionDetailLines({
    actions: [
      { action: 'click', x: 1, y: 2 },
      { action: 'type_text', text: 'hi' },
    ],
  });
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('1. '));
  assert.ok(lines[1].startsWith('2. '));
  assert.deepEqual(describeActionDetailLines(undefined), []);
  assert.equal(describeActionDetailLines({ action: 'click', x: 5, y: 6 }).length, 1);

  const commandItem = normalizeUnifiedLogItem({
    id: 'slog_c',
    seq: 8,
    at: AT,
    source: 'op',
    kind: 'command',
    summary: 'rm -rf build',
    action: 'command',
    device_id: 'dev_1',
    device_name: 'PC-1',
    job_id: 'job_7',
    allowed: true,
    detail: { command: 'rm -rf build', cwd: 'C:\\proj', elevated: true, exit_code: 2, job_state: 'succeeded', text: '' },
    image: null,
  });
  const model = buildLogDrawerModel(commandItem);
  assert.equal(model.kindLabel, 'コマンド');
  assert.equal(model.command, 'rm -rf build');
  assert.equal(model.cwd, 'C:\\proj');
  assert.equal(model.elevated, true);
  assert.equal(model.exitCode, 2);
  assert.equal(model.jobState, 'succeeded');
  assert.equal(model.jobId, 'job_7');
  assert.equal(model.deviceLabel, 'PC-1');
  assert.equal(model.hasImage, false);

  const imgItem = normalizeUnifiedLogItem({
    id: 'slog_i',
    seq: 9,
    at: AT,
    source: 'op',
    kind: 'op',
    summary: '左クリック',
    action: 'click',
    detail: { action_detail: { actions: [{ action: 'click', x: 1, y: 2 }, { action: 'type_text', text: 'a' }] }, payload_summary: '2操作' },
    image: { url: '/api/admin/screen/logs/slog_i/image', width: 640, height: 480, mime: 'image/jpeg' },
    has_image: true,
  });
  const imgModel = buildLogDrawerModel(imgItem);
  assert.equal(imgModel.hasImage, true);
  assert.equal(imgModel.imageWidth, 640);
  assert.equal(imgModel.actionLines.length, 2);
  assert.equal(imgModel.actionDetail, undefined);

  const auditItem = unifiedLogFromAudit(auditRow(3, AT, { detail: 'raw detail', action: 'settings.update' }));
  const auditModel = buildLogDrawerModel(auditItem);
  assert.equal(auditModel.auditText, 'raw detail');
  assert.equal(auditModel.denied, false);
});

test('#8 deep-link focus parsing and resolution (?seq / ?log / ?job)', () => {
  assert.deepEqual(parseLogFocus('?seq=42'), { seq: 42 });
  assert.deepEqual(parseLogFocus('?kind=op&log=slog_2&device=d'), { logId: 'slog_2' });
  assert.deepEqual(parseLogFocus('?job=job_9'), { jobId: 'job_9' });
  assert.deepEqual(parseLogFocus(''), {});
  assert.deepEqual(parseLogFocus('?seq=abc'), {});

  const rows = [
    unifiedLogFromAudit(auditRow(42, AT)),
    unifiedLogFromScreenLog(screenRow(7, AT)),
    unifiedLogFromJobEvent({ id: 'job_9', state: 'running', at: AT, command: 'dir' })!,
  ];
  assert.equal(findLogByFocus(rows, { seq: 42 })?.id, 'audit:42');
  assert.equal(findLogByFocus(rows, { logId: 'slog_7' })?.id, 'slog_7');
  assert.equal(findLogByFocus(rows, { jobId: 'job_9' })?.id, 'job:job_9');
  assert.equal(findLogByFocus(rows, { seq: 999 }), undefined);
  assert.deepEqual(focusForItem(rows[0]), { seq: 42 });
  assert.deepEqual(focusForItem(rows[1]), { logId: 'slog_7' });
  assert.deepEqual(focusForItem(rows[2]), { jobId: 'job_9' });
});

test('#8 sandbox GET /api/admin/logs mock: unified rows, kind/result/q/include_read filters and cursor paging', async () => {
  const c = new SandboxHubClient();
  const all = await c.listLogs({ kind: 'all', limit: 50 });
  assert.ok(all.items.length >= 5);
  assert.equal(all.order, 'desc');
  // both audit and screen log rows appear in one unified list
  assert.ok(all.items.some((x) => x.source === 'audit'));
  assert.ok(all.items.some((x) => x.source === 'op'));
  // descending order
  for (let i = 1; i < all.items.length; i++) {
    assert.ok((Date.parse(all.items[i - 1].at) || 0) >= (Date.parse(all.items[i].at) || 0));
  }
  // screenshot row carries image url + has_image
  const shot = all.items.find((x) => x.action === 'screenshot');
  assert.ok(shot);
  assert.equal(shot?.has_image, true);
  assert.equal(shot?.image?.url, '/api/admin/screen/logs/slog_demo01/image');

  // kind=command returns the command row
  const cmds = await c.listLogs({ kind: 'command', limit: 50 });
  assert.ok(cmds.items.length >= 1);
  assert.ok(cmds.items.every((x) => x.kind === 'command'));
  assert.ok(cmds.items.some((x) => x.summary.includes('git status')));

  // kind=op excludes commands
  const ops = await c.listLogs({ kind: 'op', limit: 50 });
  assert.ok(ops.items.every((x) => x.kind === 'op'));

  // result=fail only denied audit rows
  const failed = await c.listLogs({ kind: 'all', result: 'fail', limit: 50 });
  assert.ok(failed.items.length >= 1);
  assert.ok(failed.items.every((x) => x.allowed === false));

  // q filter
  const q = await c.listLogs({ kind: 'all', q: 'auth.login', limit: 50 });
  assert.ok(q.items.some((x) => x.action === 'auth.login'));

  // cursor paging: page 2 is strictly older and disjoint from page 1
  const p1 = await c.listLogs({ kind: 'all', limit: 3 });
  assert.equal(p1.items.length, 3);
  assert.equal(p1.has_more, true);
  assert.ok(p1.next_before);
  const p2 = await c.listLogs({ kind: 'all', limit: 3, before: p1.next_before });
  assert.ok(p2.items.length >= 1);
  const ids1 = new Set(p1.items.map((x) => x.id));
  assert.ok(p2.items.every((x) => !ids1.has(x.id)));

  // include_read=true surfaces read-only admin rows (hidden by default)
  const withRead = await c.listLogs({ kind: 'all', limit: 100, include_read: true });
  assert.ok(withRead.items.length >= all.items.length);
});
