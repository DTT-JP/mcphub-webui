import test from 'node:test';
import assert from 'node:assert/strict';
import { SandboxHubClient } from './sandbox';
import { visibleSettings, isDangerousSetting, formatSettingHuman } from './settings';
import { diffLines } from './diff';

test('sandbox #11: mail boxes, read_by_owner/thread_count/has_attachments and delete', async () => {
  const c = new SandboxHubClient();
  const inbox = await c.listAdminMail({ box: 'inbox', order: 'desc', limit: 50 });
  assert.ok(inbox.items.length >= 2);
  assert.ok(inbox.items.every((m) => ((m.to ?? []) as string[]).includes('owner_01')));
  assert.ok(inbox.items.some((m) => m.read_by_owner === true));
  assert.ok(inbox.items.some((m) => m.read_by_owner === false));

  const sent = await c.listAdminMail({ box: 'sent', limit: 50 });
  assert.ok(sent.items.length >= 1);
  assert.ok(sent.items.every((m) => m.sender_id === 'owner_01'));

  const others = await c.listAdminMail({ box: 'others', limit: 50 });
  assert.equal(others.items.length, 0);

  const unread = await c.listAdminMail({ box: 'unread', limit: 50 });
  assert.ok(unread.items.every((m) => m.read_by_owner === false));

  // thread_count / has_attachments
  const threadMail = inbox.items.find((m) => m.thread_count && m.thread_count > 1);
  assert.ok(threadMail, 'reply pair should report thread_count > 1');
  const withAtt = inbox.items.find((m) => m.id === 'mail_001');
  assert.equal(withAtt?.has_attachments, true);

  // search q=
  const q = await c.listAdminMail({ box: 'all', q: 'バックアップ手順', limit: 50 });
  assert.ok(q.items.every((m) => /バックアップ手順/.test(m.subject + m.excerpt)));

  // delete removes mail and emits mail deleted event
  const events: string[] = [];
  const ac = new AbortController();
  const stream = c.streamAdminEvents({
    signal: ac.signal,
    onAnyEvent: (ev) => {
      if (ev.event === 'mail') events.push((ev.data as { state?: string })?.state ?? '');
    },
  });
  await c.adminDeleteMail('mail_002');
  await new Promise((r) => setTimeout(r, 10));
  ac.abort();
  await stream.catch(() => undefined);
  const after = await c.listAdminMail({ box: 'all', limit: 50 });
  assert.ok(!after.items.some((m) => m.id === 'mail_002'));
  assert.ok(events.includes('deleted'));
});

test('sandbox #15: board unread counts, mark read, delete post and validation', async () => {
  const c = new SandboxHubClient();
  const before = await c.listAdminMail({ box: 'inbox' });
  assert.ok(before.items.length > 0);
  const badges0 = await c.getBadges();
  assert.equal(typeof badges0.unread_threads, 'number');
  assert.ok((badges0.unread_threads ?? 0) >= 1, 'threads start unread for the owner');

  const threads = await c.listBoardThreads({ order: 'desc', limit: 50 });
  const t = threads.items.find((x) => x.id === 'brd_01');
  assert.ok(t);
  assert.equal(t?.unread, true);
  assert.ok(t?.last_post_excerpt && t.last_post_author_name);
  assert.equal(t?.pinned, true);

  // Opening a thread marks read and clears the badge.
  const detail = await c.getBoardThread('brd_01');
  assert.equal(detail.posts.length, 2);
  const threads2 = await c.listBoardThreads({ order: 'desc', limit: 50 });
  assert.equal(threads2.items.find((x) => x.id === 'brd_01')?.unread, false);

  // delete a post
  await c.adminDeleteBoardPost('pst_01');
  const detail2 = await c.getBoardThread('brd_01');
  assert.deepEqual(detail2.posts.map((p) => p.id), ['pst_02']);

  // mark read API
  const mr = await c.markBoardThreadRead('brd_02', 1);
  assert.equal(mr.last_read_seq, 1);
  // board search q=
  const found = await c.listBoardThreads({ q: 'バックアップ', limit: 50 });
  assert.ok(found.items.some((x) => x.id === 'brd_02'));
  const none = await c.listBoardThreads({ q: '存在しない語句', limit: 50 });
  assert.equal(none.items.length, 0);
});

test('sandbox #13: file stats include pending uploads and owner names', async () => {
  const c = new SandboxHubClient();
  const stats = await c.getFileStats();
  assert.ok(stats.limit_bytes > 0);
  assert.ok(stats.file_count >= 2);
  assert.ok(stats.used_bytes > 0);
  assert.ok(stats.upload_pending_count >= 1);
  assert.equal(stats.free_bytes, Math.max(0, stats.limit_bytes - stats.used_bytes - stats.upload_pending_bytes));
  assert.ok(stats.by_owner.every((o) => typeof o.owner_name === 'string' && o.owner_name.length > 0));
  const files = await c.listAdminFiles();
  assert.ok(files.every((f) => typeof f.owner_name === 'string' && f.owner_name.length > 0));
  // pagination cursor
  const page2 = await c.listAdminFiles(11);
  assert.ok(page2.every((f) => (f.seq ?? 0) > 11));
});

test('sandbox #12: settings carry Japanese metadata and hide deprecated keys', async () => {
  const c = new SandboxHubClient();
  const settings = await c.getSettings();
  const entries = visibleSettings(settings, '');
  assert.ok(entries.length > 10);
  assert.ok(entries.every((e) => e.title !== e.key), 'every visible setting has a Japanese title');
  assert.ok(entries.every((e) => e.description.length > 0 && e.unit.length > 0));
  assert.ok(!entries.some((e) => e.key === 'bootstrap_code_sec'), 'deprecated key hidden');
  const storage = settings.shared_storage_max_bytes;
  assert.equal(formatSettingHuman(storage.value, storage.unit), '30 GiB (32,212,254,720 バイト)');
  assert.equal(isDangerousSetting('shared_storage_max_bytes', storage), true);
  const byTitle = visibleSettings(settings, 'ストレージ');
  assert.ok(byTitle.some((e) => e.key === 'shared_storage_max_bytes'));
});

test('sandbox live quality settings: live_screenshot_fps is 1..60 and 60 fps saves', async () => {
  const c = new SandboxHubClient();
  const settings = await c.getSettings();
  // Same bounds and Japanese metadata as mcphub v0.3.0-Suzume.7 (not the old 1..10 cap).
  const fps = settings.live_screenshot_fps;
  assert.ok(fps, 'sandbox exposes live_screenshot_fps');
  assert.equal(fps.min, 1);
  assert.equal(fps.max, 60);
  assert.equal(fps.default, 5);
  assert.equal(fps.unit, 'fps');
  assert.equal(fps.category, 'screen');
  assert.equal(fps.title, 'ライブ画面監視の配信フレームレート');
  const desc = fps.description ?? '';
  assert.ok(desc.includes('1〜60'));
  assert.equal(desc.includes('1〜10'), false, 'old 1..10 cap description is gone');
  assert.equal(settings.live_screenshot_quality.max, 100);
  assert.equal(settings.live_screenshot_max_width.max, 3840);
  assert.equal(settings.live_screenshot_rate_per_sec.max, 120);
  // The settings screen finds it by Japanese name.
  const found = visibleSettings(settings, 'フレームレート');
  assert.ok(found.some((e) => e.key === 'live_screenshot_fps'));
  // Saving 60 fps works through putSettings; 61 is rejected as out of range.
  const updated = await c.putSettings({ live_screenshot_fps: 60 });
  assert.equal(updated.live_screenshot_fps.value, 60);
  await assert.rejects(() => c.putSettings({ live_screenshot_fps: 61 }), /範囲外/);
  const still = await c.getSettings();
  assert.equal(still.live_screenshot_fps.value, 60, 'rejected patch leaves the saved value unchanged');
});

test('sandbox #14: guide proposals diff, approve updates version, reject stays and can be revised', async () => {
  const c = new SandboxHubClient();
  const list = await c.listGuideProposals({ status: 'pending' });
  assert.ok(list.length >= 1);
  const pending = list.find((p) => p.action === 'update' && p.guide_id === 'mail');
  assert.ok(pending);

  const detail = await c.getGuideProposal(pending!.id);
  assert.ok(detail.body.length > 0);
  assert.ok(detail.current_guide);
  // base_version 2 vs current version 3 → stale warning
  assert.equal(detail.base_version_stale, true);
  const diff = diffLines(detail.current_guide?.body ?? '', detail.body);
  assert.ok(diff.summary.added >= 1);

  // reject → guide is unchanged, proposal remains in place with reason
  const rej = await c.decideGuideProposal(pending!.id, 'reject', '書き直してください');
  assert.equal(rej.status, 'rejected');
  const guideAfterReject = await c.getGuide('mail');
  assert.equal(guideAfterReject.version, 3);
  const rejected = await c.getGuideProposal(pending!.id);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.decision_reason, '書き直してください');

  // edit & resubmit (revised_from) then approve → version bumps
  const resubmitted = await c.submitGuideUpdateProposal('mail', {
    title: guideAfterReject.title,
    summary: guideAfterReject.summary,
    when_to_use: guideAfterReject.when_to_use,
    body: guideAfterReject.body + '\n- box 絞込を追記',
    base_version: guideAfterReject.version,
    note: '修正版',
    revised_from: pending!.id,
  });
  assert.equal(resubmitted.status, 'pending');
  const resubDetail = await c.getGuideProposal(resubmitted.id);
  assert.equal(resubDetail.revised_from, pending!.id);
  assert.equal(resubDetail.base_version_stale, false);
  const appr = await c.decideGuideProposal(resubmitted.id, 'approve');
  assert.equal(appr.status, 'approved');
  const guideAfterApprove = await c.getGuide('mail');
  assert.equal(guideAfterApprove.version, 4);
  assert.match(guideAfterApprove.body, /box 絞込を追記/);

  // withdraw flow
  const created = await c.createGuideProposal({
    title: '新規ガイド提案',
    summary: 's',
    when_to_use: 'w',
    body: 'body',
    note: 'n',
  });
  const wd = await c.withdrawGuideProposal(created.id);
  assert.equal(wd.status, 'withdrawn');
});

test('sandbox #20/#18/#7: meta, agent versions, binary live frames and screen input', async () => {
  const c = new SandboxHubClient();
  const meta = await c.getMeta();
  assert.equal(meta.version, '0.2.3');
  assert.equal(meta.min_webui_version, '0.2.0');
  assert.equal(meta.min_agent_version, '0.2.0');
  const br = await c.getBriefing();
  assert.equal(br.hub_version, '0.2.3');
  assert.ok(!('unread_calls' in br));
  assert.ok(!('board_id' in br.me));
  const devices = await c.listDevices();
  assert.ok(devices.some((d) => d.agent_version === '0.2.2'));
  assert.ok(devices.some((d) => d.agent_version === '0.1.0'));

  // #18: binary live frame returns Blob + capture metadata
  const frame = await c.takeLiveScreenshot('dev_win01', 'screen', { live: true, format: 'jpeg', quality: 70, max_width: 1280 });
  assert.ok(frame.blob.size > 0);
  assert.equal(frame.capture.window_id, 'screen');
  assert.ok(frame.capture.capture_id.length > 0);
  assert.equal(frame.capture.width, 1280);

  // #7: screen / monitor:N targets accept input with capture_id
  const cap = await c.takeScreenshot('dev_win01', 'screen');
  const res = await c.sendWindowInput('dev_win01', 'screen', {
    capture_id: cap.capture_id,
    action: 'click',
    button: 'left',
    at: { x: 500, y: 500 },
    coord_mode: 'normalized',
  });
  assert.equal(res.state, 'succeeded');
  const res2 = await c.sendWindowInput('dev_win01', 'monitor:0', {
    capture_id: cap.capture_id,
    action: 'keys',
    keys: ['Return'],
  });
  assert.equal(res2.state, 'succeeded');
});
