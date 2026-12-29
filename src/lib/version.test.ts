import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions,
  evaluateVersionStatus,
  formatVersionLabel,
  isVersionMismatch,
  normalizeVersion,
  parseSemver,
  pickAgentVersion,
} from './version';
import type { DeviceInfo, HubMeta } from '../types/mcphub';
import { buildVersionRows } from '../components/VersionPanel';

test('parseSemver / compareVersions handle semver strings (#20)', () => {
  assert.deepEqual(parseSemver('v0.2.2'), { major: 0, minor: 2, patch: 2 });
  assert.deepEqual(parseSemver('1.10.0-beta'), { major: 1, minor: 10, patch: 0 });
  assert.equal(parseSemver('abc'), null);
  assert.equal(compareVersions('0.2.2', '0.2.2'), 0);
  assert.equal(compareVersions('0.2.1', '0.2.2'), -1);
  assert.equal(compareVersions('1.0.0', '0.9.9'), 1);
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1);
  assert.equal(compareVersions('bad', '0.1.0'), null);
  assert.equal(normalizeVersion(' v1.2.3 '), '1.2.3');
});

test('evaluateVersionStatus marks only versions below the floor as below (#20)', () => {
  assert.equal(evaluateVersionStatus('0.2.2', '0.2.0'), 'ok');
  assert.equal(evaluateVersionStatus('0.1.9', '0.2.0'), 'below');
  assert.equal(evaluateVersionStatus('', '0.2.0'), 'missing');
  assert.equal(evaluateVersionStatus('0.2.0', undefined), 'ok');
  assert.equal(evaluateVersionStatus('dev', '0.2.0'), 'unknown');
});

test('isVersionMismatch and labels (#20)', () => {
  assert.equal(isVersionMismatch('0.2.2', '0.2.2'), false);
  assert.equal(isVersionMismatch('0.2.1', '0.2.2'), true);
  assert.equal(isVersionMismatch(undefined, '0.2.2'), false);
  assert.equal(formatVersionLabel('Hub', '0.2.2'), 'Hub v0.2.2');
  assert.equal(formatVersionLabel('hubctl', ''), 'hubctl —');
  assert.equal(pickAgentVersion({ agent_version: '0.2.2', version: '0.1.0' }), '0.2.2');
  assert.equal(pickAgentVersion({ version: '0.1.0' }), '0.1.0');
});

test('buildVersionRows lists Hub/WebUI/hubctl/Agents and flags only below-floor rows (#20)', () => {
  const meta: HubMeta = {
    name: 'mcphub',
    version: '0.2.2',
    api_version: 'v1',
    min_hubctl_version: '0.2.0',
    min_webui_version: '0.2.0',
    min_agent_version: '0.2.0',
  };
  const devices: DeviceInfo[] = [
    { id: 'd1', name: 'PC-A', agent_version: '0.2.2' },
    { id: 'd2', name: 'PC-B', agent_version: '0.1.9' },
    { id: 'd3', name: 'PC-C' },
  ];
  const rows = buildVersionRows(meta, '0.2.2', devices);
  assert.deepEqual(
    rows.map((r) => [r.key, r.status]),
    [
      ['hub', 'ok'],
      ['webui', 'ok'],
      ['hubctl', 'unknown'],
      ['agent:d1', 'ok'],
      ['agent:d2', 'below'],
      ['agent:d3', 'missing'],
    ],
  );
  // WebUI older than the floor → below (red + compatibility notice).
  const old = buildVersionRows(meta, '0.1.7', devices);
  assert.equal(old.find((r) => r.key === 'webui')?.status, 'below');
});
