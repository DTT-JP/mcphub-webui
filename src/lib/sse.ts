/**
 * Shared contracts for the Hub admin SSE stream (`/api/admin/events`).
 *
 * Hub v0.2.2 (#39) publishes typed domain events with the minimal payload
 * `{ id, state, at }` for mail / call / board / file / approval / stop / sign /
 * pairing / principal / settings / ai_task / guide / session / transfer.
 * Only `audit` events carry an SSE `id:` (seq) and support Last-Event-ID replay.
 */

/** Typed domain event names added by Hub v0.2.2 (#39). */
export const DOMAIN_SSE_EVENTS = [
  'mail',
  'call',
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
] as const;

export type DomainSseEvent = (typeof DOMAIN_SSE_EVENTS)[number];

const DOMAIN_SET: ReadonlySet<string> = new Set<string>(DOMAIN_SSE_EVENTS);

export function isDomainSseEvent(name: string): name is DomainSseEvent {
  return DOMAIN_SET.has(name);
}

/** Enriched / legacy event types that still carry full payloads. */
export const RICH_SSE_EVENTS = ['activity', 'badges', 'screen_log', 'job', 'audit'] as const;

/**
 * Synthetic event delivered to `subscribeEvents` listeners after the shared
 * stream reconnects, so every screen can refetch its latest page (skipCache).
 */
export const SSE_RECONNECT_EVENT = 'reconnect';

/** Minimal payload of a typed domain event (`{ id, state, at }`). */
export interface DomainSsePayload {
  id: string;
  state: string;
  at: string;
}

export function parseDomainSsePayload(data: unknown): DomainSsePayload | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const raw = data as Record<string, unknown>;
  if (typeof raw.id !== 'string' || typeof raw.state !== 'string') return null;
  return {
    id: raw.id,
    state: raw.state,
    at: typeof raw.at === 'string' ? raw.at : '',
  };
}

/**
 * GET cache path prefixes to invalidate when an SSE event arrives (#4).
 * Keys are event names; values are request-URI prefixes (without query).
 */
export const SSE_INVALIDATE_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  mail: ['/api/admin/mail', '/api/v1/mail', '/api/admin/activity'],
  call: ['/api/admin/calls', '/api/v1/calls', '/api/admin/activity'],
  board: ['/api/admin/board', '/api/v1/board', '/api/admin/activity'],
  file: ['/api/admin/files', '/api/v1/files', '/api/admin/uploads', '/api/admin/activity'],
  approval: ['/api/admin/approvals', '/api/admin/activity'],
  stop: ['/api/admin/stops'],
  sign: ['/api/admin/signs', '/api/v1/devices'],
  pairing: ['/api/admin/pairing', '/api/admin/clients'],
  principal: ['/api/admin/principals', '/api/v1/directory', '/api/admin/dashboard'],
  settings: ['/api/admin/settings'],
  ai_task: ['/api/admin/ai/tasks', '/api/v1/ai/tasks'],
  guide: ['/api/v1/guides'],
  session: ['/api/admin/sessions', '/api/admin/tokens'],
  transfer: ['/api/admin/jobs', '/api/admin/devices'],
  screen_log: ['/api/admin/screen/logs', '/api/admin/logs'],
  job: ['/api/admin/jobs', '/api/v1/jobs', '/api/admin/logs'],
  activity: ['/api/admin/activity'],
  audit: ['/api/admin/audit', '/api/admin/logs'],
};

/** Returns the cache prefixes to invalidate for an SSE event name ([] when none). */
export function invalidatePrefixesForEvent(eventName: string): readonly string[] {
  return SSE_INVALIDATE_PREFIXES[eventName] ?? [];
}

/** True for SSE event names that should refresh sidebar badges. */
export function shouldRefreshBadgesForEvent(eventName: string): boolean {
  if (isDomainSseEvent(eventName)) return true;
  return (
    eventName === 'activity' ||
    eventName === 'screen_log' ||
    eventName === 'job' ||
    (SSE_INVALIDATE_PREFIXES[eventName]?.length ?? 0) > 0 && eventName !== 'audit'
  );
}

/**
 * Pure debounce/visibility state machine used by `useLiveEvents`.
 * While the page is hidden no fetch is issued; the pending reload is remembered
 * and fired once the tab becomes visible again (差分取得).
 */
export type LiveReloadReason = 'event' | 'reconnect' | 'visible';

export interface LiveReloadScheduler {
  /** Queue a reload (debounced). Returns true if it will fire immediately, false if held while hidden. */
  request(reason: LiveReloadReason, fire: (reason: LiveReloadReason) => void): void;
  /** Call on visibilitychange; returns true when a hidden->visible catch-up should run. */
  onVisibility(visible: boolean, fire: (reason: LiveReloadReason) => void): boolean;
  cancel(): void;
}

export function createLiveReloadScheduler(
  debounceMs: number,
  isHidden: () => boolean = () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
): LiveReloadScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: LiveReloadReason | null = null;
  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return {
    request(reason, fire) {
      if (isHidden()) {
        // Hidden: stop timers/fetches; remember to catch up when visible.
        pending = pending === null ? 'visible' : reason === 'reconnect' ? 'reconnect' : pending;
        clear();
        return;
      }
      pending = pending === 'reconnect' ? 'reconnect' : reason;
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        const next = pending;
        pending = null;
        if (next) fire(next);
      }, Math.max(0, debounceMs));
    },
    onVisibility(visible, fire) {
      if (!visible) return false;
      clear();
      const next = pending;
      pending = null;
      fire(next ?? 'visible');
      return true;
    },
    cancel() {
      pending = null;
      clear();
    },
  };
}
