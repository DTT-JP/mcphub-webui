import test from 'node:test';
import assert from 'node:assert/strict';
import { lastAdminFileSeq, mayHaveMoreAdminFiles, mergeAdminFiles, summarizeFileUsage } from './files';
import type { AdminFileItem, FileStats } from '../types/mcphub';

test('summarizeFileUsage reflects pending uploads in the capacity bar (#13)', () => {
  const stats: FileStats = {
    limit_bytes: 1000,
    used_bytes: 300,
    free_bytes: 500,
    file_count: 3,
    version_count: 4,
    upload_pending_count: 1,
    upload_pending_bytes: 200,
    by_owner: [],
  };
  const u = summarizeFileUsage(stats);
  assert.equal(u.hasLimit, true);
  assert.equal(u.reservedBytes, 500);
  assert.equal(u.usedPct, 50);
  assert.equal(u.freePct, 50);
  const noLimit = summarizeFileUsage({ ...stats, limit_bytes: 0 });
  assert.equal(noLimit.hasLimit, false);
  assert.equal(noLimit.freePct, 100);
});

test('mergeAdminFiles dedupes by id and lastAdminFileSeq picks the cursor (#13)', () => {
  const a: AdminFileItem[] = [
    { id: 'f1', seq: 11, owner_id: 'o1', name: 'a', size: 1, sha256: 'x' },
    { id: 'f2', seq: 12, owner_id: 'o1', name: 'b', size: 1, sha256: 'y' },
  ];
  const merged = mergeAdminFiles(a, [
    { id: 'f2', seq: 12, owner_id: 'o1', name: 'b', size: 1, sha256: 'y' },
    { id: 'f3', seq: 13, owner_id: 'o2', name: 'c', size: 1, sha256: 'z' },
  ]);
  assert.deepEqual(merged.map((f) => f.id), ['f1', 'f2', 'f3']);
  assert.equal(lastAdminFileSeq(a), 12);
  assert.equal(lastAdminFileSeq([]), null);
  assert.equal(mayHaveMoreAdminFiles(200), true);
  assert.equal(mayHaveMoreAdminFiles(199), false);
});
