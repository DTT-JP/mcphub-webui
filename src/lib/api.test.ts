import test from 'node:test';
import assert from 'node:assert/strict';
import { HubApiError, McpHubApiClient } from './api';
import { generateKeyPairMaterial } from './crypto';
import { isUnsupportedApiError } from './rules';

const keysPromise = generateKeyPairMaterial();

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

type Handler = (url: string, init: RequestInit, body: string, calls: RecordedCall[]) => Response | Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installMockFetch(handler: Handler) {
  const original = globalThis.fetch;
  const calls: RecordedCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    const h = init?.headers;
    if (h && typeof h === 'object' && !(h instanceof Headers) && !Array.isArray(h)) {
      for (const [k, v] of Object.entries(h as Record<string, string>)) headers[k.toLowerCase()] = String(v);
    }
    const body = typeof init?.body === 'string' ? init.body : '';
    const rec: RecordedCall = { url, method: init?.method ?? 'GET', headers, body };
    calls.push(rec);
    return handler(url, init ?? {}, body, calls);
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

async function makeClient(opts?: { cacheTtlMs?: number; maxConcurrent?: number; retryBaseMs?: number; maxTries?: number }) {
  const keys = await keysPromise;
  return new McpHubApiClient({
    hubUrl: 'https://hub.test',
    clientId: 'cli_test',
    keys,
    token: 'tok_test',
    cacheTtlMs: opts?.cacheTtlMs ?? 0,
    maxConcurrent: opts?.maxConcurrent ?? 4,
    retryBaseMs: opts?.retryBaseMs ?? 1,
    maxTries: opts?.maxTries ?? 3,
  });
}

test('GET in-flight dedupe + short TTL cache + invalidation on mutation', async (t) => {
  const mock = installMockFetch((url, _init, body) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      const parsed = body ? (JSON.parse(body) as { count?: number }) : {};
      if (parsed.count) return jsonResponse({ challenges: Array.from({ length: parsed.count }, (_, i) => `ch_${i}`) });
      return jsonResponse({ challenge: 'ch_single' });
    }
    if (url.endsWith('/api/admin/clients')) {
      return jsonResponse({ items: [{ id: 'cli_1', name: 'Desktop', created_at: '2026-12-28T00:00:00Z' }] });
    }
    if (url.endsWith('/api/v1/auth/reauth')) {
      return jsonResponse({ valid_until: new Date(Date.now() + 300_000).toISOString() });
    }
    return jsonResponse({ code: 'not_found', message: 'nope' }, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 2000 });
  const [a, b] = await Promise.all([client.listClients(), client.listClients()]);
  assert.equal(a[0].name, 'Desktop');
  assert.equal(b[0].name, 'Desktop');
  // Third call hits the short TTL cache.
  await client.listClients();
  const clientCalls = mock.calls.filter((c) => c.url.endsWith('/api/admin/clients'));
  assert.equal(clientCalls.length, 1, 'concurrent + cached calls must hit the network only once');
  // Batch challenge pool: one POST with count returned 12 challenges.
  const challengeCalls = mock.calls.filter((c) => c.url.endsWith('/api/v1/auth/challenge'));
  assert.equal(challengeCalls.length, 1);
  assert.equal((JSON.parse(challengeCalls[0].body) as { count?: number }).count, 12);

  // A mutation invalidates the GET cache.
  await client.reauth();
  await client.listClients();
  assert.equal(mock.calls.filter((c) => c.url.endsWith('/api/admin/clients')).length, 2);
});

test('429 rate_limited retries with exponential backoff using a fresh challenge each time', async (t) => {
  let challengeN = 0;
  let whoamiN = 0;
  const challengesUsed: string[] = [];
  const mock = installMockFetch((url, _init, _body) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      challengeN += 1;
      return jsonResponse({ challenge: `single_${challengeN}` });
    }
    if (url.endsWith('/api/v1/whoami')) {
      whoamiN += 1;
      challengesUsed.push(_init.headers ? String((_init.headers as Record<string, string>)['X-Challenge']) : '');
      if (whoamiN === 1) return jsonResponse({ code: 'rate_limited', message: 'slow down', retryable: true }, 429);
      return jsonResponse({ id: 'p1', name: 'me', kind: 'admin', disabled: false });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ retryBaseMs: 1, maxTries: 3 });
  const who = await client.getWhoami();
  assert.equal(who.name, 'me');
  assert.equal(whoamiN, 2);
  // v0.2.0 server only returned {challenge}: single mode, one fresh challenge per attempt.
  assert.equal(challengeN, 2);
  assert.notEqual(challengesUsed[0], challengesUsed[1]);
});

test('429 gives up after maxTries attempts and surfaces the HubApiError', async (t) => {
  let whoamiN = 0;
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) return jsonResponse({ challenge: 'c1' });
    if (url.endsWith('/api/v1/whoami')) {
      whoamiN += 1;
      return jsonResponse({ code: 'rate_limited', message: 'slow down', retryable: true }, 429);
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ retryBaseMs: 1, maxTries: 3 });
  await assert.rejects(() => client.getWhoami(), (err: unknown) => {
    assert.ok(err instanceof HubApiError);
    assert.equal(err.payload.status, 429);
    assert.equal(isUnsupportedApiError(err), false);
    return true;
  });
  assert.equal(whoamiN, 3);
});

test('v0.2.1 challenge batching reuses pooled single-use challenges across requests', async (t) => {
  let challengeCalls = 0;
  const used: string[] = [];
  const mock = installMockFetch((url, _init, body) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      challengeCalls += 1;
      const parsed = JSON.parse(body) as { count?: number };
      const n = parsed.count ?? 1;
      return jsonResponse({
        challenge: 'ch_0',
        challenges: Array.from({ length: n }, (_, i) => `pool_${challengeCalls}_${i}`),
      });
    }
    if (url.includes('/api/admin/audit')) {
      used.push(String((_init.headers as Record<string, string>)?.['X-Challenge'] ?? ''));
      return jsonResponse({ items: [], has_more: false });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 0 });
  for (let i = 0; i < 5; i++) {
    await client.listAudit({ q: `needle-${i}` });
  }
  assert.equal(used.length, 5);
  assert.equal(new Set(used).size, 5, 'each request must use its own single-use challenge');
  assert.equal(challengeCalls, 1, '5 requests fit in one batch of 12 challenges');
});

test('v0.2.0 Hub rejecting {count} with 400 falls back to single-challenge mode without recurring errors', async (t) => {
  let challengeCalls = 0;
  let countAttempts = 0;
  const mock = installMockFetch((url, _init, body) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      challengeCalls += 1;
      const parsed = body ? (JSON.parse(body) as { count?: number }) : {};
      if (parsed.count) {
        countAttempts += 1;
        return jsonResponse({ code: 'bad_args', message: 'unknown field count' }, 400);
      }
      return jsonResponse({ challenge: `legacy_${challengeCalls}` });
    }
    if (url.endsWith('/api/v1/whoami')) {
      return jsonResponse({ id: 'p1', name: 'me', kind: 'admin', disabled: false });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 0 });
  const who = await client.getWhoami();
  assert.equal(who.name, 'me');
  assert.equal(countAttempts, 1, 'only one probe should include count before falling back');
  // Subsequent requests stay in single mode (never send count again).
  await client.getDirectory().catch(() => undefined);
  assert.equal(countAttempts, 1);
});

test('404 from a v0.2.1-only endpoint is classified as unsupported (no retry); 429 never is', async (t) => {
  let dashboardCalls = 0;
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) return jsonResponse({ challenge: 'c1' });
    if (url.endsWith('/api/admin/dashboard')) {
      dashboardCalls += 1;
      return jsonResponse({ code: 'not_found', message: 'not found' }, 404);
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ retryBaseMs: 1, maxTries: 3 });
  await assert.rejects(
    () => client.getDashboard(),
    (err: unknown) => {
      assert.ok(err instanceof HubApiError);
      assert.equal(isUnsupportedApiError(err), true);
      return true;
    },
  );
  assert.equal(dashboardCalls, 1, '404 must not be retried');
});

test('GET cache and in-flight dedupe preserve response headers (ETag)', async (t) => {
  let listCalls = 0;
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) return jsonResponse({ challenge: 'c_hdr' });
    if (url.endsWith('/api/admin/clients')) {
      listCalls += 1;
      return new Response(JSON.stringify({ items: [{ id: 'cli_1', name: 'Desktop', created_at: '2026-12-28T00:00:00Z' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json', ETag: '"7"' },
      });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 2000 });
  const raw = client as unknown as {
    request: (method: string, uri: string) => Promise<{ data: unknown; headers: Headers }>;
  };
  const [a, b] = await Promise.all([raw.request('GET', '/api/admin/clients'), raw.request('GET', '/api/admin/clients')]);
  assert.equal(a.headers.get('ETag'), '"7"', 'in-flight waiter keeps the original response headers');
  assert.equal(b.headers.get('ETag'), '"7"');
  const cached = await raw.request('GET', '/api/admin/clients');
  assert.equal(cached.headers.get('ETag'), '"7"', 'TTL cache hit keeps the original response headers');
  assert.equal(listCalls, 1, 'concurrent + cached callers share one network response');
  // Mutating returned headers must not corrupt the cached copy.
  a.headers.set('ETag', '"tampered"');
  const again = await raw.request('GET', '/api/admin/clients');
  assert.equal(again.headers.get('ETag'), '"7"');
});

test('getGrants always reads a fresh ETag from the server (no stale cache on 412 recovery)', async (t) => {
  let serverEtag = '"3"';
  let grantGets = 0;
  const putIfMatch: string[] = [];
  const mock = installMockFetch((url, init) => {
    if (url.endsWith('/api/v1/auth/challenge')) return jsonResponse({ challenge: 'c_grants' });
    if (url.endsWith('/api/admin/principals/p1/grants')) {
      const method = (init.method ?? 'GET').toUpperCase();
      if (method === 'GET') {
        grantGets += 1;
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json', ETag: serverEtag },
        });
      }
      if (method === 'PUT') {
        const h = (init.headers ?? {}) as Record<string, string>;
        putIfMatch.push(h['If-Match'] ?? '');
        if (h['If-Match'] !== serverEtag) {
          return jsonResponse({ code: 'precondition_failed', message: 'etag mismatch' }, 412);
        }
        serverEtag = '"5"';
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json', ETag: serverEtag },
        });
      }
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 2000 });
  const first = await client.getGrants('p1');
  assert.equal(first.etag, '"3"');
  assert.equal(first.etagFromHeader, true);
  // Even inside the GET-cache TTL, a second load must hit the server again.
  const second = await client.getGrants('p1');
  assert.equal(second.etag, '"3"');
  assert.equal(grantGets, 2);

  // Another admin bumps the version on the server -> our save conflicts (412).
  serverEtag = '"4"';
  await assert.rejects(
    () => client.putGrants('p1', [], second.etag),
    (err: unknown) => err instanceof HubApiError && err.payload.status === 412,
  );
  assert.equal(putIfMatch[0], '"3"');
  // 412 recovery must see the server's new ETag, not the stale cached one.
  const latest = await client.getGrants('p1');
  assert.equal(latest.etag, '"4"');
  assert.equal(latest.etagFromHeader, true);
  const saved = await client.putGrants('p1', [], latest.etag);
  assert.equal(saved.etag, '"5"');
  assert.equal(putIfMatch[1], '"4"');
});

test('readDeviceFile bypasses the GET cache so content and sha256 stay fresh', async (t) => {
  let version = 1;
  const fileCalls: string[] = [];
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) return jsonResponse({ challenge: 'c_file' });
    if (url.includes('/api/v1/devices/dev1/files')) {
      fileCalls.push(url);
      const text = `v${version}`;
      return jsonResponse({
        type: 'file',
        data_base64: Buffer.from(text, 'utf8').toString('base64'),
        sha256: 'a'.repeat(64),
        size: text.length,
      });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 2000 });
  const f1 = await client.readDeviceFile('dev1', 'C:/note.txt');
  assert.equal(f1.content, 'v1');
  version = 2;
  const f2 = await client.readDeviceFile('dev1', 'C:/note.txt');
  assert.equal(f2.content, 'v2');
  assert.equal(fileCalls.length, 2, 'each open re-reads from the device');
});

test('concurrency limiter caps parallel signed requests', async (t) => {
  let active = 0;
  let maxActive = 0;
  const mock = installMockFetch(async (url, _init, body) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      const parsed = JSON.parse(body) as { count?: number };
      return jsonResponse({ challenges: Array.from({ length: parsed.count ?? 1 }, (_, i) => `c_${i}`) });
    }
    if (url.includes('/api/admin/audit')) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return jsonResponse({ items: [], has_more: false });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 0, maxConcurrent: 2 });
  await Promise.all(Array.from({ length: 6 }, (_, i) => client.listAudit({ q: `parallel-${i}` })));
  assert.ok(maxActive <= 2, `expected <= 2 concurrent requests, saw ${maxActive}`);
  assert.equal(maxActive, 2);
});

test('logout keepalive pre-signs a ticket and fires fetch with keepalive on pagehide (#3)', async (t) => {
  let challengeN = 0;
  const logoutCalls: Array<{ headers: Record<string, string>; keepalive?: boolean }> = [];
  const mock = installMockFetch((url, init) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      challengeN += 1;
      return jsonResponse({ challenge: `ch_logout_${challengeN}` });
    }
    if (url.endsWith('/api/v1/auth/logout')) {
      logoutCalls.push({ headers: (init.headers ?? {}) as Record<string, string>, keepalive: init.keepalive });
      return new Response(null, { status: 204 });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const keys = await keysPromise;
  const client = new McpHubApiClient({
    hubUrl: 'https://hub.test',
    clientId: 'cli_test',
    keys,
    token: 'tok_test',
    cacheTtlMs: 0,
    maxTries: 1,
  });
  assert.equal(client.logoutKeepalive(), false, 'no ticket before prepare');
  await client.prepareLogoutKeepalive();
  assert.equal(client.logoutKeepalive(), true);
  assert.equal(client.logoutKeepalive(), false, 'the single-use ticket is consumed once');
  assert.equal(logoutCalls.length, 1);
  assert.equal(logoutCalls[0].keepalive, true);
  assert.equal(logoutCalls[0].headers.Authorization, 'Bearer tok_test');
  assert.equal(logoutCalls[0].headers['X-Challenge'], 'ch_logout_1');
  assert.ok(logoutCalls[0].headers['X-Client-Signature']);
});

test('401 responses surface the re-login prompt via onUnauthorized, but not for logout (#3)', async (t) => {
  let notices = 0;
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) return jsonResponse({ challenge: 'c_401' });
    if (url.endsWith('/api/v1/auth/logout')) {
      return jsonResponse({ code: 'unauthorized', message: 'token expired' }, 401);
    }
    return jsonResponse({ code: 'unauthorized', message: 'token expired' }, 401);
  });
  t.after(() => mock.restore());

  const keys = await keysPromise;
  const client = new McpHubApiClient({
    hubUrl: 'https://hub.test',
    clientId: 'cli_test',
    keys,
    token: 'tok_test',
    cacheTtlMs: 0,
    maxTries: 1,
    onUnauthorized: () => {
      notices += 1;
    },
  });

  await assert.rejects(() => client.getWhoami(), (err: unknown) => err instanceof HubApiError && err.payload.status === 401);
  assert.equal(notices, 1);
  // Throttled: a second 401 within 5 seconds does not pop the prompt again.
  await assert.rejects(() => client.listClients());
  assert.equal(notices, 1);
  // Logout/reauth must never trigger the session-expired prompt themselves.
  await assert.rejects(() => client.logout());
  assert.equal(notices, 1);
});

test('client pairing registers an alphanumeric XXXX-XXXX code and polls approval (#17)', async (t) => {
  const mock = installMockFetch((url, init) => {
    if (url.endsWith('/api/v1/pairing') && (init.method ?? '').toUpperCase() === 'POST') {
      return jsonResponse({ id: 'pair_1', code: 'ABCD-2345', poll_secret: 'secret_poll' }, 201);
    }
    if (url.endsWith('/api/v1/pairing/pair_1')) {
      if ((init.headers as Record<string, string>)?.['X-Poll-Secret'] === 'secret_poll') {
        return jsonResponse({ status: 'approved', client_id: 'cli_new' });
      }
      return jsonResponse({ code: 'not_found', message: 'no' }, 404);
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const keys = await keysPromise;
  const { startClientPairing, pollClientPairing } = await import('./api');
  const started = await startClientPairing({ hubUrl: 'https://hub.test', name: 'Web Console', keys });
  assert.equal(started.code, 'ABCD-2345');
  assert.equal(started.poll_secret, 'secret_poll');
  const post = mock.calls.find((c) => c.url.endsWith('/api/v1/pairing') && c.method.toUpperCase() === 'POST');
  assert.ok(post);
  const sent = JSON.parse(post!.body) as Record<string, string>;
  assert.equal(sent.kind, 'client');
  assert.equal(sent.name, 'Web Console');
  assert.ok(sent.client_key && sent.user_key);
  assert.ok(post!.headers['x-client-signature'] && post!.headers['x-user-signature']);

  const polled = await pollClientPairing({ hubUrl: 'https://hub.test', pairingId: started.id, pollSecret: started.poll_secret });
  assert.equal(polled.status, 'approved');
  assert.equal(polled.client_id, 'cli_new');
});

test('polling / single-item / dashboard GETs bypass the list cache (#4)', async (t) => {
  let challengeN = 0;
  let dashCalls = 0;
  let jobCalls = 0;
  let aiCalls = 0;
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      challengeN += 1;
      return jsonResponse({ challenge: `c_${challengeN}` });
    }
    if (url.endsWith('/api/admin/dashboard')) {
      dashCalls += 1;
      return jsonResponse({ counts: {}, active_stops: [], pending_approvals: [], devices: [], pending_pairings: [], recent_audit: [] });
    }
    if (url.includes('/api/v1/jobs/job1')) {
      jobCalls += 1;
      return jsonResponse({ job_id: 'job1', state: 'running' });
    }
    if (url.includes('/api/v1/ai/tasks/ai1')) {
      aiCalls += 1;
      return jsonResponse({ task_id: 'ai1', state: 'running' });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 5000 });
  await client.getDashboard();
  await client.getDashboard();
  assert.equal(dashCalls, 2, 'getDashboard is never served from cache');

  // Concurrent polling calls must not share a stale in-flight promise either.
  await Promise.all([client.getJob('job1'), client.getJob('job1')]);
  await client.getJob('job1');
  assert.equal(jobCalls, 3, 'getJob forces skipCache even if a caller passes skipCache:false');
  await client.getJob('job1', 0, { skipCache: false });
  assert.equal(jobCalls, 4);

  await Promise.all([client.getAiTask('ai1'), client.getAiTask('ai1')]);
  await client.getAiTask('ai1');
  assert.equal(aiCalls, 3, 'getAiTask always hits the network');
});

test('list collections keep the short TTL cache; skipCache: true bypasses it (#4)', async (t) => {
  let challengeN = 0;
  let approvalCalls = 0;
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      challengeN += 1;
      return jsonResponse({ challenge: `c_${challengeN}` });
    }
    if (url.includes('/api/admin/approvals')) {
      approvalCalls += 1;
      return jsonResponse({ items: [{ id: 'apr_1', requester_id: 'p1', summary: 's', state: 'pending' }] });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 5000 });
  await client.listApprovals({ status: 'all', limit: 200 });
  await client.listApprovals({ status: 'all', limit: 200 });
  assert.equal(approvalCalls, 1, 'list collection is cached for first paint / back navigation');

  await client.listApprovals({ status: 'all', limit: 200 }, { skipCache: true });
  assert.equal(approvalCalls, 2, 'skipCache forces the SSE / polling refetch to the network');
});

test('invalidate(prefix) evicts only the matching cached list and advances the generation (#4)', async (t) => {
  let challengeN = 0;
  const counts: Record<string, number> = { approvals: 0, stops: 0, clients: 0 };
  const mock = installMockFetch((url) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      challengeN += 1;
      return jsonResponse({ challenge: `c_${challengeN}` });
    }
    if (url.includes('/api/admin/approvals')) {
      counts.approvals += 1;
      return jsonResponse({ items: [] });
    }
    if (url.includes('/api/admin/stops')) {
      counts.stops += 1;
      return jsonResponse({ items: [] });
    }
    if (url.includes('/api/admin/clients')) {
      counts.clients += 1;
      return jsonResponse({ items: [] });
    }
    return jsonResponse({}, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 5000 });
  await Promise.all([client.listApprovals(), client.listStops(), client.listClients()]);
  assert.deepEqual(counts, { approvals: 1, stops: 1, clients: 1 });

  // SSE `approval` event -> only the approvals list is invalidated.
  client.invalidate('/api/admin/approvals');
  await client.listApprovals();
  assert.equal(counts.approvals, 2);
  await client.listStops();
  await client.listClients();
  assert.equal(counts.stops, 1, 'unmatched cached list stays warm');
  assert.equal(counts.clients, 1, 'unmatched cached list stays warm');

  // No prefix -> whole cache cleared.
  client.invalidate();
  await Promise.all([client.listStops(), client.listClients()]);
  assert.equal(counts.stops, 2);
  assert.equal(counts.clients, 2);
});

test('Wave 3 API contracts: meta, mail box/delete, files/stats, board read/delete post, guide proposals (#11 #13 #14 #15 #20)', async (t) => {
  const calls: RecordedCall[] = [];
  const mock = installMockFetch((url, init, body, recs) => {
    calls.push({ url, method: init.method ?? 'GET', headers: {}, body });
    if (url.endsWith('/api/v1/auth/challenge')) {
      const parsed = body ? (JSON.parse(body) as { count?: number }) : {};
      if (parsed.count) return jsonResponse({ challenges: Array.from({ length: parsed.count }, (_, i) => `ch_${i}`) });
      return jsonResponse({ challenge: 'ch_single' });
    }
    if (url.endsWith('/api/v1/meta')) {
      return jsonResponse({ name: 'mcphub', version: '0.2.2', api_version: 'v1', min_hubctl_version: '0.2.0', min_webui_version: '0.2.0', min_agent_version: '0.2.0' });
    }
    if (url.includes('/api/admin/mail?')) {
      return jsonResponse({ items: [{ seq: 1, id: 'm1', sender_id: 's1', subject: 'hi', excerpt: 'e', recipients: [], created_at: 't', read_by_owner: false, thread_count: 2, has_attachments: true }] });
    }
    if (url.endsWith('/api/admin/mail/m1') && init.method === 'DELETE') return new Response(null, { status: 204 });
    if (url.endsWith('/api/admin/files/stats')) {
      return jsonResponse({ limit_bytes: 100, used_bytes: 40, free_bytes: 50, file_count: 2, version_count: 3, upload_pending_count: 1, upload_pending_bytes: 10, by_owner: [{ owner_id: 'o1', owner_name: 'Owner', file_count: 2, used_bytes: 40 }] });
    }
    if (url.endsWith('/api/admin/board/posts/p1') && init.method === 'DELETE') return new Response(null, { status: 204 });
    if (url.endsWith('/api/v1/board/threads/t1/read')) return jsonResponse({ thread_id: 't1', last_read_seq: 5, read_at: 'now' });
    if (url.includes('/api/v1/guides/proposals?status=pending')) {
      return jsonResponse({ items: [{ id: 'g1', guide_id: 'mail', action: 'update', base_version: 1, title: 'T', summary: 'S', when_to_use: '', status: 'pending', author_id: 'a1', note: '', created_at: 't' }] });
    }
    if (url.endsWith('/api/v1/guides/proposals/g1') && init.method === 'GET') {
      return jsonResponse({ id: 'g1', guide_id: 'mail', action: 'update', base_version: 1, title: 'T', summary: 'S', when_to_use: '', status: 'pending', author_id: 'a1', note: '', created_at: 't', body: 'B', current_guide: { id: 'mail', title: 'T', summary: 'S', when_to_use: '', body: 'B0', version: 2 }, base_version_stale: true });
    }
    if (url.endsWith('/api/admin/guides/proposals/g1/decision')) return jsonResponse({ id: 'g1', status: 'approved' });
    if (url.endsWith('/api/v1/guides/mail/proposals')) return jsonResponse({ id: 'g2', status: 'pending' });
    if (url.endsWith('/api/v1/guides/proposals') && init.method === 'POST') return jsonResponse({ id: 'g3', status: 'pending' });
    if (url.endsWith('/api/v1/guides/proposals/g1/withdraw')) return jsonResponse({ id: 'g1', status: 'withdrawn' });
    // binary screenshot
    if (url.includes('/screenshot') && url.includes('binary=true')) {
      return new Response(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }), {
        status: 200,
        headers: {
          'content-type': 'image/jpeg',
          'x-mcphub-capture-id': 'cap_9',
          'x-mcphub-width': '1280',
          'x-mcphub-height': '720',
          'x-mcphub-rect-x': '10',
          'x-mcphub-rect-y': '20',
          'x-mcphub-rect-width': '1920',
          'x-mcphub-rect-height': '1080',
          'x-mcphub-window-title': 'Win',
          'x-mcphub-app': 'App',
        },
      });
    }
    if (url.includes('/screenshot')) {
      return jsonResponse({ capture_id: 'cap_json', width: 640, height: 480, image_base64: 'AAAA', mime_type: 'image/png' });
    }
    return jsonResponse({ code: 'not_found', message: 'nope' }, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 0 });

  const meta = await client.getMeta();
  assert.equal(meta.version, '0.2.2');
  assert.equal(meta.min_agent_version, '0.2.0');

  const mail = await client.listAdminMail({ box: 'inbox', q: 'hi', limit: 50 });
  assert.equal(mail.items[0].read_by_owner, false);
  assert.equal(mail.items[0].thread_count, 2);
  assert.equal(mail.items[0].has_attachments, true);
  const mailCall = calls.find((c) => c.url.includes('/api/admin/mail?'));
  assert.ok(mailCall?.url.includes('box=inbox'));
  assert.ok(mailCall?.url.includes('q=hi'));
  await client.adminDeleteMail('m1');
  const delMail = calls.find((c) => c.url.endsWith('/api/admin/mail/m1') && c.method === 'DELETE');
  assert.ok(delMail);

  const stats = await client.getFileStats();
  assert.equal(stats.upload_pending_bytes, 10);
  assert.equal(stats.by_owner[0].owner_name, 'Owner');

  await client.adminDeleteBoardPost('p1');
  assert.ok(calls.some((c) => c.url.endsWith('/api/admin/board/posts/p1') && c.method === 'DELETE'));
  const read = await client.markBoardThreadRead('t1', 5);
  assert.equal(read.last_read_seq, 5);
  const readCall = calls.find((c) => c.url.endsWith('/api/v1/board/threads/t1/read'));
  assert.deepEqual(JSON.parse(readCall?.body || '{}'), { last_read_seq: 5 });

  const proposals = await client.listGuideProposals({ status: 'pending' });
  assert.equal(proposals[0].id, 'g1');
  const pd = await client.getGuideProposal('g1');
  assert.equal(pd.base_version_stale, true);
  assert.equal(pd.current_guide?.version, 2);
  await client.decideGuideProposal('g1', 'approve');
  const decCall = calls.find((c) => c.url.endsWith('/api/admin/guides/proposals/g1/decision'));
  assert.deepEqual(JSON.parse(decCall?.body || '{}'), { decision: 'approve' });
  await client.submitGuideUpdateProposal('mail', { title: 'T', body: 'B' });
  assert.ok(calls.some((c) => c.url.endsWith('/api/v1/guides/mail/proposals') && c.method === 'POST'));
  await client.createGuideProposal({ title: 'T', body: 'B' });
  await client.withdrawGuideProposal('g1');

  // #18 binary live frame (v0.3.0-Suzume.7: target fps rides in the body and query as fps)
  const frame = await client.takeLiveScreenshot('d1', 'screen', { live: true, format: 'jpeg', quality: 70, max_width: 1280, fps: 60 });
  assert.equal(frame.blob.size, 4);
  assert.equal(frame.capture.capture_id, 'cap_9');
  assert.equal(frame.capture.width, 1280);
  assert.equal(frame.capture.height, 720);
  assert.deepEqual(frame.capture.rect, { x: 10, y: 20, width: 1920, height: 1080 });
  assert.equal(frame.capture.window_title, 'Win');
  const binCall = calls.find((c) => c.url.includes('binary=true'));
  assert.ok(binCall?.url.includes('format=jpeg'));
  assert.ok(binCall?.url.includes('quality=70'));
  assert.ok(binCall?.url.includes('max_width=1280'));
  assert.ok(binCall?.url.includes('fps=60'));
  const liveBody = JSON.parse(binCall?.body || '{}');
  assert.equal(liveBody.live, true);
  assert.equal(liveBody.binary, true);
  assert.equal(liveBody.format, 'jpeg');
  assert.equal(liveBody.quality, 70);
  assert.equal(liveBody.max_width, 1280);
  assert.equal(liveBody.fps, 60);

  // fps is clamped into the Hub contract 1..60 before it is sent (query and body alike).
  await client.takeLiveScreenshot('d1', 'screen', { live: true, format: 'jpeg', fps: 120 });
  const clampedBin = calls.filter((c) => c.url.includes('binary=true')).at(-1);
  assert.ok(clampedBin?.url.includes('fps=60'), 'fps=120 is sent as fps=60 in the query');
  assert.equal(JSON.parse(clampedBin?.body || '{}').fps, 60, 'fps=120 is sent as fps=60 in the body');
  await client.takeLiveScreenshot('d1', 'screen', { live: true, format: 'jpeg', fps: 0.2 });
  const lowBin = calls.filter((c) => c.url.includes('binary=true')).at(-1);
  assert.ok(lowBin?.url.includes('fps=1'), 'fps below 1 is clamped up to 1');
  assert.equal(JSON.parse(lowBin?.body || '{}').fps, 1);

  // #18 screenshot options are sent in the JSON body
  const shot = await client.takeScreenshot('d1', 'win1', { live: true, format: 'jpeg', quality: 55, max_width: 1600 });
  assert.equal(shot.capture_id, 'cap_json');
  const shotCall = calls.find((c) => c.url.includes('/screenshot') && !c.url.includes('binary=true'));
  const shotBody = JSON.parse(shotCall?.body || '{}');
  assert.equal(shotBody.format, 'jpeg');
  assert.equal(shotBody.quality, 55);
  assert.equal(shotBody.max_width, 1600);
  assert.equal('fps' in shotBody, false, 'no fps is sent when the caller did not ask for one');

  // JSON live fallback (older Hub without binary:true) carries fps too
  const shotLive = await client.takeScreenshot('d1', 'win1', { live: true, format: 'jpeg', quality: 40, max_width: 1280, fps: 30 });
  assert.equal(shotLive.capture_id, 'cap_json');
  const shotLiveCall = calls.filter((c) => c.url.includes('/screenshot') && !c.url.includes('binary=true')).at(-1);
  const shotLiveBody = JSON.parse(shotLiveCall?.body || '{}');
  assert.equal(shotLiveBody.live, true);
  assert.equal(shotLiveBody.fps, 30);
  // The JSON live fallback clamps fps the same way (120 -> 60).
  await client.takeScreenshot('d1', 'win1', { live: true, format: 'jpeg', fps: 120 });
  const shotClampedCall = calls.filter((c) => c.url.includes('/screenshot') && !c.url.includes('binary=true')).at(-1);
  assert.equal(JSON.parse(shotClampedCall?.body || '{}').fps, 60);
});

test('mcphub v0.2.3 #67 contracts: 10-permission grant save, defensive grant filtering and call-free mail/board bodies', async (t) => {
  const mock = installMockFetch((url, init, body) => {
    if (url.endsWith('/api/v1/auth/challenge')) {
      const parsed = body ? (JSON.parse(body) as { count?: number }) : {};
      if (parsed.count) return jsonResponse({ challenges: Array.from({ length: parsed.count }, (_, i) => `ch_${i}`) });
      return jsonResponse({ challenge: 'ch_single' });
    }
    if (url.endsWith('/api/admin/principals/p1/grants') && init.method === 'GET') {
      // A pre-#67 Hub DB still has a stale call.create grant row.
      return new Response(
        JSON.stringify([
          { permission: 'mail.use', effect: 'allow' },
          { permission: 'call.create', effect: 'allow' },
          { permission: 'file.read', effect: 'deny', path_prefix: '/secret' },
        ]),
        { status: 200, headers: { 'content-type': 'application/json', ETag: '"3"' } },
      );
    }
    if (url.endsWith('/api/admin/principals/p1/grants') && init.method === 'PUT') {
      const list = JSON.parse(body) as Array<{ permission: string; effect: string }>;
      // Mimic Hub putGrants validation (unknown permission -> 400 bad_request).
      if (list.some((g) => g.permission === 'call.create' || g.permission === 'legacy.unknown')) {
        return jsonResponse({ code: 'bad_request', message: 'bad request' }, 400);
      }
      return new Response(JSON.stringify(list), {
        status: 200,
        headers: { 'content-type': 'application/json', ETag: '"4"' },
      });
    }
    if (url.endsWith('/api/v1/mail') && init.method === 'POST') {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      for (const banned of ['create_call', 'not_before', 'expires_at', 'detail_ref']) {
        if (banned in parsed) return jsonResponse({ code: 'bad_request', message: `unknown field ${banned}` }, 400);
      }
      return jsonResponse({
        id: 'mail_1',
        mail_id: 'mail_1',
        thread_id: 'mail_1',
        notification: { to: true, cc: false, bcc: false, notified_ids: ['owner_01'] },
      }, 201);
    }
    if (url.endsWith('/api/v1/board/threads') && init.method === 'POST') {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      for (const banned of ['notify_targets', 'urgency']) {
        if (banned in parsed) return jsonResponse({ code: 'bad_request', message: `unknown field ${banned}` }, 400);
      }
      return jsonResponse({ id: 'brd_1', post_id: 'pst_1' }, 201);
    }
    if (url.endsWith('/api/v1/board/threads/brd_1/posts') && init.method === 'POST') {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      for (const banned of ['notify_targets', 'urgency']) {
        if (banned in parsed) return jsonResponse({ code: 'bad_request', message: `unknown field ${banned}` }, 400);
      }
      return jsonResponse({ id: 'pst_2', thread_id: 'brd_1' }, 201);
    }
    if (url.endsWith('/api/admin/badges')) {
      return jsonResponse({ pending_approvals: 1, pending_pairings: 0, pending_oauth: 0, flagged_activity: 0, active_stops: 0, unread_threads: 2, unread_mail_owner: 3 });
    }
    if (url.endsWith('/api/v1/briefing')) {
      return jsonResponse({
        me: { id: 'p1', name: 'owner', kind: 'admin' },
        hub_version: '0.2.3',
        unread_mail: 3,
        unread_threads: 2,
        devices: [],
        active_stops: [],
        permissions_summary: { allow: [], approve: [], deny: [] },
      });
    }
    return jsonResponse({ code: 'not_found', message: 'nope' }, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 0 });
  const anyClient = client as unknown as Record<string, unknown>;
  // #67 removed calls / mail-and-call / board rotate from the Hub API and this client.
  assert.equal(anyClient.listCalls, undefined);
  assert.equal(anyClient.listAdminCalls, undefined);
  assert.equal(anyClient.createCall, undefined);
  assert.equal(anyClient.actCall, undefined);
  assert.equal(anyClient.sendMailAndCall, undefined);
  assert.equal(anyClient.rotateBoardId, undefined);
  assert.equal(anyClient.getAdminCall, undefined);

  // Load: stale call.create is filtered out of the editor state.
  const loaded = await client.getGrants('p1');
  assert.equal(loaded.etag, '"3"');
  assert.deepEqual(loaded.grants.map((g) => g.permission), ['mail.use', 'file.read']);

  // Save: even if a stale row is still in state, PUT only sends the 10 known permissions -> 200 (not 400).
  const staleDraft = [
    { permission: 'mail.use', effect: 'allow' as const },
    { permission: 'call.create', effect: 'allow' as const },
    { permission: 'legacy.unknown', effect: 'deny' as const },
    { permission: 'file.read', effect: 'deny' as const, path_prefix: '/secret' },
  ] as unknown as Parameters<typeof client.putGrants>[1];
  const saved = await client.putGrants('p1', staleDraft, loaded.etag);
  assert.equal(saved.etag, '"4"');
  assert.deepEqual(saved.grants.map((g) => g.permission), ['mail.use', 'file.read']);
  const putCall = mock.calls.find((c) => c.url.endsWith('/api/admin/principals/p1/grants') && c.method === 'PUT');
  const sent = JSON.parse(putCall?.body || '[]') as Array<{ permission: string }>;
  assert.deepEqual(sent.map((g) => g.permission), ['mail.use', 'file.read']);
  assert.ok(!sent.some((g) => g.permission === 'call.create'));

  // A 10-permission payload (all remaining permissions) saves cleanly.
  const ten = [
    'device.view', 'screen.view', 'input.control', 'file.read', 'file.write', 'file.delete',
    'cmd.run', 'cmd.admin', 'mail.use', 'ai.invoke',
  ].map((permission) => ({ permission: permission as never, effect: 'allow' as const }));
  const saveTen = await client.putGrants('p1', ten, '"4"');
  assert.equal(saveTen.grants.length, 10);

  // Mail: only the v0.2.3 fields go on the wire.
  const mail = await client.sendMail({
    to: ['owner_01'],
    subject: 'hello',
    body: 'body',
    urgency: 'normal',
    notify_to: true,
  });
  assert.equal(mail.id, 'mail_1');
  assert.ok(!('calls' in mail));
  const mailCall = mock.calls.find((c) => c.url.endsWith('/api/v1/mail') && c.method === 'POST');
  const mailBody = JSON.parse(mailCall?.body || '{}') as Record<string, unknown>;
  assert.equal(mailBody.create_call, undefined);
  assert.equal(mailBody.detail_ref, undefined);

  // Board: notify_targets / urgency no longer sent.
  const thread = await client.createBoardThread({ title: 'T', body: 'B' });
  assert.equal(thread.id, 'brd_1');
  const post = await client.createBoardPost('brd_1', { body: 'reply', reply_to: 'pst_1' });
  assert.equal(post.id, 'pst_2');

  // Badges / briefing: no unread_calls or board_id on v0.2.3.
  const badges = await client.getBadges();
  assert.ok(!('unread_calls' in badges));
  assert.equal(badges.unread_mail_owner, 3);
  assert.equal(badges.unread_threads, 2);
  const br = await client.getBriefing();
  assert.ok(!('unread_calls' in br));
  assert.ok(!('board_id' in br.me));
  assert.equal(br.unread_mail, 3);
});
