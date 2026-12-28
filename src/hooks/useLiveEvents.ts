import { useEffect, useRef } from 'react';
import { useHub } from '../context/HubContext';
import type { AdminStreamEvent } from '../lib/api';
import {
  SSE_RECONNECT_EVENT,
  createLiveReloadScheduler,
  type LiveReloadReason,
} from '../lib/sse';

export interface LiveEventsOptions {
  /**
   * SSE event names this screen reacts to (e.g. ['approval', 'badges']).
   * The synthetic `reconnect` event and `visibilitychange` are always handled.
   */
  events: readonly string[];
  /** Called when a matching event arrives, after reconnect, or when the tab becomes visible. */
  reload: (reason: LiveReloadReason, ev?: AdminStreamEvent) => void | Promise<void>;
  /** Debounce window in ms (default 400). */
  debounceMs?: number;
  enabled?: boolean;
}

/**
 * Subscribe a screen to only its own domain events (issue #19).
 * - Debounces bursts so one re-fetch covers several events.
 * - Skips fetches while the tab is hidden and catches up (差分取得) when visible.
 * - Refetches the latest page when the shared SSE stream reconnects.
 */
export function useLiveEvents({ events, reload, debounceMs = 400, enabled = true }: LiveEventsOptions): void {
  const { subscribeEvents } = useHub();
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const eventsKey = events.join(',');

  useEffect(() => {
    if (!enabled) return;
    const wanted = new Set(eventsKey ? eventsKey.split(',') : []);
    const scheduler = createLiveReloadScheduler(debounceMs);
    let lastEvent: AdminStreamEvent | undefined;
    const fire = (reason: LiveReloadReason) => {
      const ev = lastEvent;
      lastEvent = undefined;
      try {
        void reloadRef.current(reason, ev);
      } catch {
        // screen receivers must never break the shared stream
      }
    };
    const unsub = subscribeEvents((ev) => {
      if (ev.event === SSE_RECONNECT_EVENT) {
        scheduler.request('reconnect', fire);
        return;
      }
      if (!wanted.has(ev.event)) return;
      lastEvent = ev;
      scheduler.request('event', fire);
    });
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        scheduler.onVisibility(true, fire);
      } else {
        scheduler.request('visible', fire);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsub();
      document.removeEventListener('visibilitychange', onVisibility);
      scheduler.cancel();
    };
  }, [subscribeEvents, eventsKey, debounceMs, enabled]);
}
