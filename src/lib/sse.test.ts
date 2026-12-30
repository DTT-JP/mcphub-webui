import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOMAIN_SSE_EVENTS,
  SSE_RECONNECT_EVENT,
  createLiveReloadScheduler,
  invalidatePrefixesForEvent,
  isDomainSseEvent,
  parseDomainSsePayload,
  shouldRefreshBadgesForEvent,
} from './sse';

test('all 13 typed Hub domain SSE events are recognised (#19; #67 removed call)', () => {
  const expected = [
    'mail',
    'board',
    'file',
    'approval',
    'stop',
    'sign',
    'pairing',
    'principal',
    'settings',
    'ai_task',
    'guide',
    'session',
    'transfer',
  ];
  assert.deepEqual([...DOMAIN_SSE_EVENTS].sort(), [...expected].sort());
  for (const name of expected) {
    assert.equal(isDomainSseEvent(name), true, name);
    assert.equal(shouldRefreshBadgesForEvent(name), true, name);
    assert.ok(invalidatePrefixesForEvent(name).length > 0, `${name} should invalidate cache prefixes`);
  }
  assert.equal(isDomainSseEvent('call'), false);
  assert.equal(isDomainSseEvent('audit'), false);
  assert.equal(isDomainSseEvent('unknown'), false);
  assert.equal(shouldRefreshBadgesForEvent('audit'), false);
  assert.equal(SSE_RECONNECT_EVENT, 'reconnect');
});

test('parseDomainSsePayload accepts only the minimal {id,state,at} payload', () => {
  assert.deepEqual(parseDomainSsePayload({ id: 'apr_1', state: 'allowed', at: '2026-12-29T00:00:00Z' }), {
    id: 'apr_1',
    state: 'allowed',
    at: '2026-12-29T00:00:00Z',
  });
  assert.deepEqual(parseDomainSsePayload({ id: 'x', state: 'sent' }), { id: 'x', state: 'sent', at: '' });
  assert.equal(parseDomainSsePayload(null), null);
  assert.equal(parseDomainSsePayload('text'), null);
  assert.equal(parseDomainSsePayload({ id: 'x' }), null);
  assert.equal(parseDomainSsePayload({ state: 'sent' }), null);
  assert.equal(parseDomainSsePayload([1, 2]), null);
});

test('createLiveReloadScheduler debounces events and catches up after hidden', async () => {
  const calls: string[] = [];
  const sched = createLiveReloadScheduler(10);
  sched.request('event', (r) => calls.push(r));
  sched.request('event', (r) => calls.push(r));
  assert.equal(calls.length, 0, 'debounced');
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(calls, ['event']);

  // hidden: requests are queued, not fired; catch-up happens once visible again
  let hidden = true;
  const hiddenSched = createLiveReloadScheduler(5, () => hidden);
  const pending: string[] = [];
  hiddenSched.request('event', (r) => pending.push(r));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(pending.length, 0, 'no fetch while hidden');
  hidden = false;
  hiddenSched.onVisibility(true, (r) => pending.push(r));
  assert.deepEqual(pending, ['visible']);
  // hidden transition does not fire
  hiddenSched.onVisibility(false, (r) => pending.push(r));
  assert.deepEqual(pending, ['visible']);
});
