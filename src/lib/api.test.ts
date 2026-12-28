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
    if (url.endsWith('/api/v1/whoami')) {
      return jsonResponse({ id: 'p1', name: 'me', kind: 'admin', disabled: false });
    }
    if (url.endsWith('/api/v1/auth/reauth')) {
      return jsonResponse({ valid_until: new Date(Date.now() + 300_000).toISOString() });
    }
    return jsonResponse({ code: 'not_found', message: 'nope' }, 404);
  });
  t.after(() => mock.restore());

  const client = await makeClient({ cacheTtlMs: 2000 });
  const [a, b] = await Promise.all([client.getWhoami(), client.getWhoami()]);
  assert.equal(a.name, 'me');
  assert.equal(b.name, 'me');
  // Third call hits the short TTL cache.
  await client.getWhoami();
  const whoamiCalls = mock.calls.filter((c) => c.url.endsWith('/api/v1/whoami'));
  assert.equal(whoamiCalls.length, 1, 'concurrent + cached calls must hit the network only once');
  // Batch challenge pool: one POST with count returned 12 challenges.
  const challengeCalls = mock.calls.filter((c) => c.url.endsWith('/api/v1/auth/challenge'));
  assert.equal(challengeCalls.length, 1);
  assert.equal((JSON.parse(challengeCalls[0].body) as { count?: number }).count, 12);

  // A mutation invalidates the GET cache.
  await client.reauth();
  await client.getWhoami();
  assert.equal(mock.calls.filter((c) => c.url.endsWith('/api/v1/whoami')).length, 2);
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
