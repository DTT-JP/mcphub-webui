import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activityRoute,
  buildRouteUrl,
  canonicalRefType,
  getRouteParam,
  parseDetailRef,
  refRoute,
  refTypeLabel,
  resolveDeepLinkedWindow,
  screenLogsRedirectTarget,
  withRouteParams,
} from './route';

test('buildRouteUrl / getRouteParam / withRouteParams round-trip deep-link query params', () => {
  assert.equal(buildRouteUrl('/comms', { tab: 'mail', mail: 'm_1' }), '/comms?tab=mail&mail=m_1');
  assert.equal(buildRouteUrl('/files', { file: undefined, x: '' }), '/files');
  assert.equal(buildRouteUrl('/audit', { seq: 42 }), '/audit?seq=42');
  assert.equal(getRouteParam('?tab=mail&mail=abc', 'mail'), 'abc');
  assert.equal(getRouteParam('', 'mail'), '');
  assert.equal(getRouteParam('tab=board&thread=t1', 'thread'), 't1');

  assert.equal(
    withRouteParams('/comms', '?tab=mail&mail=abc', { tab: 'board', thread: 't1', mail: undefined }),
    '/comms?tab=board&thread=t1',
  );
  assert.equal(withRouteParams('/comms', '', { tab: 'board' }), '/comms?tab=board');
  assert.equal(withRouteParams('/files', '?file=f1', { file: null }), '/files');
});

test('refRoute builds the agreed one-click deep links for every reference type', () => {
  assert.equal(refRoute('mail', 'mail_9'), '/comms?tab=mail&mail=mail_9');
  // mcphub v0.2.3 #67 removed calls: a legacy `call` ref no longer links to a calls view.
  assert.equal(refRoute('call', 'call_9'), null);
  assert.equal(canonicalRefType('call'), 'other');
  assert.equal(refRoute('board_thread', 'brd_1'), '/comms?tab=board&thread=brd_1');
  assert.equal(refRoute('board_post', 'pst_1', { threadId: 'brd_1' }), '/comms?tab=board&thread=brd_1&post=pst_1');
  assert.equal(refRoute('file', 'fil_1'), '/files?file=fil_1');
  assert.equal(refRoute('approval', 'apr_1'), '/approvals?approval=apr_1');
  assert.equal(refRoute('device', 'dev_1'), '/devices?device=dev_1');
  assert.equal(refRoute('device', 'dev_1', { windowId: 'hwnd_1' }), '/devices?device=dev_1&window=hwnd_1');
  assert.equal(refRoute('job', 'job_1', { deviceId: 'dev_1' }), '/devices?device=dev_1&job=job_1');
  assert.equal(refRoute('principal', 'p_1'), '/principals?principal=p_1');
  assert.equal(refRoute('screen_log', 'slog_1'), '/audit?kind=op&log=slog_1');
  assert.equal(refRoute('audit', '77'), '/audit?seq=77');
  assert.equal(refRoute('ai_task', 'ai_1'), '/ai?task=ai_1');
  assert.equal(refRoute('stop', 'stp_1'), '/stops?stop=stp_1');
  assert.equal(refRoute('client', 'cli_1'), '/clients?client=cli_1');
  assert.equal(refRoute('other', 'act_demo01'), '/activity?activity=act_demo01');
  assert.equal(activityRoute('act_demo01'), '/activity?activity=act_demo01');
  assert.equal(refRoute('mail', ''), null);
  assert.equal(refRoute('other', 'no_prefix'), null);
  assert.equal(refRoute('audit', 'not-a-number'), '/audit');
});

test('screenLogsRedirectTarget maps the legacy /screen-logs URL into the unified audit log (#8)', () => {
  assert.equal(screenLogsRedirectTarget(''), '/audit?kind=op');
  assert.equal(screenLogsRedirectTarget('?log=slog_1'), '/audit?kind=op&log=slog_1');
  assert.equal(
    screenLogsRedirectTarget('?device=dev_1&actor=p_1&image=with&log=slog_2'),
    '/audit?kind=op&log=slog_2&device=dev_1&actor=p_1',
  );
  assert.equal(screenLogsRedirectTarget('?job=job_9'), '/audit?kind=op&job=job_9');
});

test('canonicalRefType / refTypeLabel normalize aliases and Japanese labels', () => {
  assert.equal(canonicalRefType('board'), 'board_thread');
  assert.equal(canonicalRefType('thread'), 'board_thread');
  assert.equal(canonicalRefType('post'), 'board_post');
  assert.equal(canonicalRefType('ai'), 'ai_task');
  assert.equal(canonicalRefType('unknown_x'), 'other');
  assert.equal(refTypeLabel('mail'), 'メール');
  assert.equal(refTypeLabel('call'), '参照');
  assert.equal(refTypeLabel('device'), 'PC');
  assert.equal(refTypeLabel('approval'), '承認');
  assert.equal(refTypeLabel('screen_log'), '画面操作');
  assert.equal(refTypeLabel('file'), 'ファイル');
});

test('parseDetailRef parses legacy `type:id` detail references', () => {
  assert.deepEqual(parseDetailRef('mail:abc123'), { type: 'mail', id: 'abc123' });
  assert.deepEqual(parseDetailRef('approval:apr_1'), { type: 'approval', id: 'apr_1' });
  assert.deepEqual(parseDetailRef('board:brd_1'), { type: 'board_thread', id: 'brd_1' });
  assert.deepEqual(parseDetailRef('board:brd_1#pst_2'), { type: 'board_post', id: 'pst_2' });
  assert.deepEqual(parseDetailRef('act_demo01'), { type: 'other', id: 'act_demo01' });
  assert.equal(parseDetailRef('just_an_opaque_id'), null);
  assert.equal(parseDetailRef(''), null);
  assert.equal(parseDetailRef(null), null);
});

test('resolveDeepLinkedWindow keeps ?window=<wid> only when the URL targets the selected device', () => {
  assert.equal(resolveDeepLinkedWindow('?device=pc_1&window=hwnd_42', 'pc_1'), 'hwnd_42');
  assert.equal(resolveDeepLinkedWindow('device=pc_1&window=screen:all', 'pc_1'), 'screen:all');
  assert.equal(resolveDeepLinkedWindow('?device=pc_1&window=hwnd_42', 'pc_2'), 'screen');
  assert.equal(resolveDeepLinkedWindow('?device=pc_1', 'pc_1'), 'screen');
  assert.equal(resolveDeepLinkedWindow('?window=hwnd_42', 'pc_1'), 'screen');
  assert.equal(resolveDeepLinkedWindow('', 'pc_1'), 'screen');
  assert.equal(resolveDeepLinkedWindow('?device=pc_1&window=hwnd_42', 'pc_1', 'fallback'), 'hwnd_42');
  assert.equal(resolveDeepLinkedWindow('?device=other&window=hwnd_42', 'pc_1', 'fallback'), 'fallback');
});
