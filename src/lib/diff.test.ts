import test from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, summarizeDiff } from './diff';

test('diffLines marks added and removed lines for guide proposals (#14)', () => {
  const before = '# メール\n- mail_send\n- 既読は mail_get';
  const after = '# メール\n- mail_send\n- 受信箱は box=inbox で絞り込む\n- 既読は mail_get';
  const diff = diffLines(before, after);
  assert.equal(diff.summary.added, 1);
  assert.equal(diff.summary.removed, 0);
  assert.equal(diff.summary.unchanged, 3);
  const added = diff.lines.find((l) => l.type === 'add');
  assert.match(added?.text ?? '', /box=inbox/);
  assert.equal(summarizeDiff(diff), '+1 / -0 行');
});

test('diffLines handles modifications and create proposals (#14)', () => {
  const diff = diffLines('a\nb\nc', 'a\nB\nc\nd');
  assert.equal(diff.summary.removed, 1);
  assert.equal(diff.summary.added, 2);
  assert.deepEqual(
    diff.lines.map((l) => l.type),
    ['same', 'del', 'add', 'same', 'add'],
  );
  const create = diffLines('', 'line1\nline2');
  assert.equal(create.summary.added, 2);
  assert.equal(summarizeDiff(create, true), '新規ガイド（2 行）');
  assert.equal(summarizeDiff(diffLines('same', 'same')), '変更なし');
});
