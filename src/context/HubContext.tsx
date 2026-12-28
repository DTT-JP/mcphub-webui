import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AdminBadges,
  Grant,
  HubMeta,
  HubRouteState,
  KeyProfile,
  PermissionName,
  Principal,
  ThemePreference,
  UnlockedKeyMaterial,
} from '../types/mcphub';
import {
  HubApiError,
  loginWithKeys,
  McpHubApiClient,
  pollClientPairing,
  startClientPairing,
  type AdminStreamEvent,
  type HubClientAdapter,
} from '../lib/api';
import {
  decryptKeyProfile,
  encryptKeyProfile,
  generateKeyPairMaterial,
  parseBackupBundle,
} from '../lib/crypto';
import {
  deleteKeyProfile,
  getAutoLockSec,
  getLastProfileId,
  getLockedWipeSec,
  getMaxSessionAuthSec,
  getThemePreference,
  listKeyProfiles,
  saveKeyProfile,
  setAutoLockSec as persistAutoLockSec,
  setLastProfileId,
  setLockedWipeSec as persistLockedWipeSec,
  setMaxSessionAuthSec as persistMaxSessionAuthSec,
  setThemePreference as persistThemePreference,
} from '../lib/keystore';
import {
  classifyApiError,
  computeLockDecision,
  isApprovalPending,
  isUnsupportedApiError,
  mergeGlobalAllowGrants,
  normalizeHubUrl,
  type LockReason,
} from '../lib/rules';
import { SandboxHubClient } from '../lib/sandbox';
import {
  SSE_RECONNECT_EVENT,
  invalidatePrefixesForEvent,
  shouldRefreshBadgesForEvent,
} from '../lib/sse';

export interface EntityInfo {
  id: string;
  name: string;
  kind?: string;
  known: boolean;
}

export interface ToastMessage {
  id: string;
  tone: 'info' | 'success' | 'warning' | 'error';
  title: string;
  detail?: string;
}

interface PendingReauthState {
  open: boolean;
  reason?: string;
}

export type SseStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

interface HubContextValue {
  // Routing
  route: HubRouteState;
  navigate: (to: string, opts?: { replace?: boolean }) => void;

  // Theme
  theme: ThemePreference;
  resolvedDark: boolean;
  setTheme: (pref: ThemePreference) => void;

  // Keystore & Session
  profiles: KeyProfile[];
  profilesLoaded: boolean;
  activeProfile: KeyProfile | null;
  client: HubClientAdapter | null;
  isAuthenticated: boolean;
  isLocked: boolean;
  lockReason: LockReason | null;
  isSandbox: boolean;
  sessionExpiresAt: string | null;
  reauthValidUntil: string | null;
  autoLockSec: number;
  setAutoLockSec: (sec: number) => void;
  maxSessionAuthSec: number;
  setMaxSessionAuthSec: (sec: number) => void;
  lockedWipeSec: number;
  setLockedWipeSec: (sec: number) => void;
  idleLockLeftSec: number;
  maxAuthLeftSec: number;
  lockedWipeLeftSec: number;

  // Auth operations
  unlockAndLogin: (profileId: string, passphrase: string) => Promise<void>;
  beginPairing: (params: {
    hubUrl: string;
    name: string;
    passphrase: string;
  }) => Promise<{ pairingId: string; code: string; pollSecret: string; draft: KeyProfile }>;
  checkPairing: (params: {
    hubUrl: string;
    pairingId: string;
    pollSecret: string;
    draft: KeyProfile;
    /** Passphrase used to encrypt the saved profile; when present, approval logs in automatically. */
    passphrase?: string;
  }) => Promise<{ completed: boolean; profile?: KeyProfile }>;
  enterSandbox: () => void;
  /** True after a 401 from the Hub; UI shows the re-login prompt (#3). */
  sessionExpired: boolean;
  acknowledgeSessionExpired: () => void;
  lockScreen: (reason?: LockReason) => void;
  unlockScreen: (passphrase?: string) => Promise<void>;
  lockSession: (opts?: { callLogout?: boolean; silent?: boolean; reasonText?: string }) => Promise<void>;
  triggerReauthModal: (reason?: string) => Promise<boolean>;
  confirmReauth: (passphrase?: string) => Promise<void>;
  cancelReauth: () => void;
  pendingReauth: PendingReauthState;

  // Keystore management
  refreshProfiles: () => Promise<void>;
  removeProfile: (id: string) => Promise<void>;
  importBackupJson: (jsonText: string) => Promise<KeyProfile>;
  changePassphrase: (profileId: string, currentPassphrase: string, newPassphrase: string) => Promise<void>;

  // Live overview counters & v0.1.8 sidebar badges
  pendingApprovalsCount: number;
  activeStopsCount: number;
  badges: AdminBadges | null;
  refreshBadges: () => Promise<void>;
  /** Shared SSE stream status (接続中 / 再接続中 / 切断). */
  sseStatus: SseStatus;
  /** Hub version and compatibility floors from GET /api/v1/meta (#20). */
  hubMeta: HubMeta | null;
  refreshMeta: () => Promise<void>;
  /** Subscribe to every parsed admin SSE event (audit / badges / activity / screen_log / job ...). */
  subscribeEvents: (listener: (ev: AdminStreamEvent) => void) => () => void;

  // Entity directory & owner permissions (v0.1.5 admin has no default grants)
  allPrincipals: Principal[];
  ownerPrincipal: Principal | null;
  ownerGrants: Grant[];
  ownerGrantsLoaded: boolean;
  refreshDirectory: (force?: boolean) => Promise<void>;
  grantOwnerPermissions: (perms: readonly PermissionName[]) => Promise<boolean>;
  resolveEntity: (id?: string | null) => EntityInfo;
  formatEntityLabel: (id?: string | null) => string;

  // Toasts & error helper
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
  handleError: (err: unknown, fallbackTitle?: string) => void;
}

const HubContext = createContext<HubContextValue | null>(null);

function readRoute(): HubRouteState {
  return {
    path: window.location.pathname || '/',
    search: window.location.search || '',
  };
}

function resolveDarkMode(pref: ThemePreference): boolean {
  if (pref === 'dark') return true;
  if (pref === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function HubProvider({ children }: { children: React.ReactNode }) {
  const [route, setRoute] = useState<HubRouteState>(readRoute);
  const [theme, setThemeState] = useState<ThemePreference>(getThemePreference);
  const [resolvedDark, setResolvedDark] = useState<boolean>(() => resolveDarkMode(getThemePreference()));
  const [autoLockSec, setAutoLockSecState] = useState<number>(getAutoLockSec);
  const [maxSessionAuthSec, setMaxSessionAuthSecState] = useState<number>(getMaxSessionAuthSec);
  const [lockedWipeSec, setLockedWipeSecState] = useState<number>(getLockedWipeSec);

  const [profiles, setProfiles] = useState<KeyProfile[]>([]);
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const [activeProfile, setActiveProfile] = useState<KeyProfile | null>(null);
  const [client, setClient] = useState<HubClientAdapter | null>(null);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string | null>(null);
  const [reauthValidUntil, setReauthValidUntil] = useState<string | null>(null);

  const [isLocked, setIsLocked] = useState(false);
  const [lockReason, setLockReason] = useState<LockReason | null>(null);
  const [idleLockLeftSec, setIdleLockLeftSec] = useState(autoLockSec);
  const [maxAuthLeftSec, setMaxAuthLeftSec] = useState(maxSessionAuthSec);
  const [lockedWipeLeftSec, setLockedWipeLeftSec] = useState(lockedWipeSec);

  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [activeStopsCount, setActiveStopsCount] = useState(0);
  const [badges, setBadges] = useState<AdminBadges | null>(null);
  const [allPrincipals, setAllPrincipals] = useState<Principal[]>([]);
  const [ownerGrants, setOwnerGrants] = useState<Grant[]>([]);
  const [ownerGrantsLoaded, setOwnerGrantsLoaded] = useState(false);
  const [entityIndex, setEntityIndex] = useState<Map<string, EntityInfo>>(() => new Map());
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [pendingReauth, setPendingReauth] = useState<PendingReauthState>({ open: false });
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sseStatus, setSseStatus] = useState<SseStatus>('disconnected');
  const [hubMeta, setHubMeta] = useState<HubMeta | null>(null);

  const sseListenersRef = useRef<Set<(ev: AdminStreamEvent) => void>>(new Set());
  const sseStatusRef = useRef<SseStatus>('disconnected');
  const sseReconnectRef = useRef<(() => void) | null>(null);
  const badgesThrottleRef = useRef<number | null>(null);
  /** Last audit seq received on the stream; sent as Last-Event-ID on reconnect (audit only). */
  const lastAuditSeqRef = useRef<number | undefined>(undefined);
  /** True once the current stream effect has connected at least once. */
  const hadConnectedRef = useRef(false);
  const directoryInflightRef = useRef<Promise<void> | null>(null);
  const directoryFetchedAtRef = useRef<number>(0);
  const reauthValidUntilRef = useRef<string | null>(null);
  const lastProactiveReauthAttemptRef = useRef<number>(0);
  const runSilentReauthRef = useRef<(() => Promise<boolean>) | null>(null);
  sseStatusRef.current = sseStatus;

  const subscribeEvents = useCallback((listener: (ev: AdminStreamEvent) => void) => {
    sseListenersRef.current.add(listener);
    return () => {
      sseListenersRef.current.delete(listener);
    };
  }, []);

  const unlockedKeysRef = useRef<UnlockedKeyMaterial | null>(null);
  const clientRef = useRef<HubClientAdapter | null>(null);
  const activeProfileRef = useRef<KeyProfile | null>(null);
  const reauthResolverRef = useRef<((ok: boolean) => void) | null>(null);
  const silentReauthPromiseRef = useRef<Promise<boolean> | null>(null);
  const returnAfterAuthRef = useRef<string | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const lastAuthAtRef = useRef<number>(Date.now());
  const lockedAtRef = useRef<number | null>(null);

  clientRef.current = client;
  activeProfileRef.current = activeProfile;

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-1), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, toast.tone === 'error' ? 6000 : 3000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleError = useCallback(
    (err: unknown, fallbackTitle?: string) => {
      if (err instanceof HubApiError) {
        const info = classifyApiError(err.payload);
        pushToast({
          tone: info.tone,
          title: info.title,
          detail: info.guidance,
        });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      pushToast({
        tone: 'error',
        title: fallbackTitle || '操作に失敗しました',
        detail: message,
      });
    },
    [pushToast],
  );

  // Sync theme to <html>
  useEffect(() => {
    const apply = () => {
      const dark = resolveDarkMode(theme);
      setResolvedDark(dark);
      document.documentElement.classList.toggle('dark', dark);
    };
    apply();
    if (theme === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
    return undefined;
  }, [theme]);

  const setTheme = useCallback((pref: ThemePreference) => {
    setThemeState(pref);
    persistThemePreference(pref);
  }, []);

  const setAutoLockSec = useCallback((sec: number) => {
    const clamped = Math.max(30, Math.min(3600, Math.floor(sec)));
    setAutoLockSecState(clamped);
    persistAutoLockSec(clamped);
  }, []);

  const setMaxSessionAuthSec = useCallback((sec: number) => {
    const clamped = Math.max(60, Math.min(7200, Math.floor(sec)));
    setMaxSessionAuthSecState(clamped);
    persistMaxSessionAuthSec(clamped);
  }, []);

  const setLockedWipeSec = useCallback((sec: number) => {
    const clamped = Math.max(15, Math.min(600, Math.floor(sec)));
    setLockedWipeSecState(clamped);
    persistLockedWipeSec(clamped);
  }, []);

  // History API routing
  const navigate = useCallback((to: string, opts?: { replace?: boolean }) => {
    const targetUrl = new URL(to, window.location.origin);
    const nextPath = targetUrl.pathname || '/';
    const nextSearch = targetUrl.search || '';
    const combined = `${nextPath}${nextSearch}`;
    if (opts?.replace) {
      window.history.replaceState({}, '', combined);
    } else if (`${window.location.pathname}${window.location.search}` !== combined) {
      window.history.pushState({}, '', combined);
    }
    setRoute({ path: nextPath, search: nextSearch });
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(readRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Capture /oauth?request_id=... when unauthenticated so user returns right after login
  useEffect(() => {
    if (!client && route.path === '/oauth' && route.search.includes('request_id=')) {
      returnAfterAuthRef.current = `${route.path}${route.search}`;
    }
  }, [client, route.path, route.search]);

  // Load IndexedDB profiles
  const refreshProfiles = useCallback(async () => {
    const list = await listKeyProfiles();
    setProfiles(list);
    setProfilesLoaded(true);
  }, []);

  useEffect(() => {
    void refreshProfiles();
  }, [refreshProfiles]);

  const applyBadges = useCallback((b: Partial<AdminBadges>) => {
    const normalized: AdminBadges = {
      pending_approvals: Number(b.pending_approvals ?? 0),
      pending_pairings: Number(b.pending_pairings ?? 0),
      pending_oauth: Number(b.pending_oauth ?? 0),
      unread_calls: Number(b.unread_calls ?? 0),
      unread_threads: Number(b.unread_threads ?? 0),
      unread_mail_owner: Number(b.unread_mail_owner ?? 0),
      flagged_activity: Number(b.flagged_activity ?? 0),
      active_stops: Number(b.active_stops ?? 0),
    };
    setBadges(normalized);
    setPendingApprovalsCount(normalized.pending_approvals);
    setActiveStopsCount(normalized.active_stops);
  }, []);

  const refreshMeta = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    try {
      const meta = await c.getMeta({ skipCache: true });
      setHubMeta(meta);
    } catch {
      // Older Hub (< v0.2.2) has no /api/v1/meta: fall back to briefing.hub_version.
      try {
        const br = await c.getBriefing({ skipCache: true });
        if (br.hub_version) setHubMeta({ name: 'mcphub', version: br.hub_version });
      } catch {
        // ignore
      }
    }
  }, []);

  const refreshBadges = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    try {
      const b = await c.getBadges();
      applyBadges(b);
      return;
    } catch (err) {
      // Older Hubs (< v0.1.8) do not expose /api/admin/badges; fall back only on genuine unsupported errors.
      if (!isUnsupportedApiError(err)) return;
    }
    try {
      const [approvals, stops] = await Promise.all([c.listApprovals({ status: 'pending' }), c.listStops()]);
      setPendingApprovalsCount(approvals.filter((a) => isApprovalPending(a)).length);
      setActiveStopsCount(stops.length);
    } catch {
      // silent background badge refresh
    }
  }, [applyBadges]);

  const DIRECTORY_TTL_MS = 30_000;

  const refreshDirectory = useCallback(async (force = false) => {
    const c = clientRef.current;
    if (!c) return;
    if (!force && Date.now() - directoryFetchedAtRef.current < DIRECTORY_TTL_MS) return;
    if (directoryInflightRef.current) return directoryInflightRef.current;
    const task = (async () => {
      const cacheOpts = force ? { skipCache: true } : undefined;
      const [principalsRes, clientsRes, filesRes] = await Promise.allSettled([
        c.listPrincipals(cacheOpts),
        c.listClients(cacheOpts),
        c.listSharedFiles(0, cacheOpts),
      ]);
      const nextMap = new Map<string, EntityInfo>();
      let owner: Principal | undefined;
      if (principalsRes.status === 'fulfilled') {
        setAllPrincipals(principalsRes.value);
        for (const p of principalsRes.value) {
          nextMap.set(p.id, { id: p.id, name: p.name, kind: p.kind, known: true });
          if (p.kind === 'admin' && !owner) owner = p;
        }
      }
      if (clientsRes.status === 'fulfilled') {
        for (const cli of clientsRes.value) {
          nextMap.set(cli.id, { id: cli.id, name: cli.name, kind: 'client', known: true });
        }
      }
      if (filesRes.status === 'fulfilled') {
        for (const f of filesRes.value.items) {
          nextMap.set(f.id, { id: f.id, name: f.name, kind: 'file', known: true });
        }
      }
      setEntityIndex(nextMap);
      directoryFetchedAtRef.current = Date.now();

      if (owner) {
        try {
          const g = await c.getGrants(owner.id);
          setOwnerGrants(g.grants);
          setOwnerGrantsLoaded(true);
        } catch {
          // leave previous state if forbidden or transient error
        }
      }
    })();
    directoryInflightRef.current = task;
    try {
      await task;
    } finally {
      if (directoryInflightRef.current === task) directoryInflightRef.current = null;
    }
  }, []);

  const ownerPrincipal = useMemo(
    () => allPrincipals.find((p) => p.kind === 'admin') ?? null,
    [allPrincipals],
  );

  const grantOwnerPermissions = useCallback(
    async (perms: readonly PermissionName[]) => {
      const c = clientRef.current;
      if (!c) return false;
      try {
        const principals = allPrincipals.length > 0 ? allPrincipals : await c.listPrincipals();
        const owner = principals.find((p) => p.kind === 'admin');
        if (!owner) {
          pushToast({ tone: 'error', title: 'オーナー (Owner) 主体が見つかりません' });
          return false;
        }
        const current = await c.getGrants(owner.id);
        const merged = mergeGlobalAllowGrants(current.grants, perms);
        const updated = await c.putGrants(owner.id, merged, current.etag);
        setOwnerGrants(updated.grants);
        setOwnerGrantsLoaded(true);
        pushToast({
          tone: 'success',
          title: 'オーナーに権限を付与しました',
          detail: perms.join(', '),
        });
        await refreshDirectory(true);
        return true;
      } catch (err) {
        handleError(err, '権限付与に失敗しました');
        return false;
      }
    },
    [allPrincipals, handleError, pushToast, refreshDirectory],
  );

  const resolveEntity = useCallback(
    (id?: string | null): EntityInfo => {
      if (!id) return { id: '', name: '—', known: false };
      const hit = entityIndex.get(id);
      if (hit) return hit;
      return { id, name: id, known: false };
    },
    [entityIndex],
  );

  const formatEntityLabel = useCallback(
    (id?: string | null): string => {
      if (!id) return '—';
      const hit = entityIndex.get(id);
      return hit ? `${hit.name} (${id})` : id;
    },
    [entityIndex],
  );

  useEffect(() => {
    if (!client) {
      setPendingApprovalsCount(0);
      setActiveStopsCount(0);
      setBadges(null);
      setAllPrincipals([]);
      setOwnerGrants([]);
      setOwnerGrantsLoaded(false);
      setEntityIndex(new Map());
      directoryFetchedAtRef.current = 0;
      directoryInflightRef.current = null;
      setSseStatus('disconnected');
      setHubMeta(null);
      return;
    }
    setReauthValidUntil(null);
    reauthValidUntilRef.current = null;
    directoryFetchedAtRef.current = 0;
    setHubMeta(null);
    void refreshBadges();
    void refreshDirectory(true);
    void refreshMeta();
  }, [client, refreshBadges, refreshDirectory, refreshMeta]);

  // Shared single SSE stream for the whole app (replaces 30s badge polling).
  // Auto-reconnects with exponential backoff and refreshes badges on events.
  // On reconnect: sends Last-Event-ID (audit seq only) and broadcasts a synthetic `reconnect`
  // event so each screen refetches its latest page (#19).
  useEffect(() => {
    if (!client || isLocked) {
      setSseStatus('disconnected');
      return;
    }
    hadConnectedRef.current = false;
    lastAuditSeqRef.current = undefined;
    let disposed = false;
    let controller: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;
    let connId = 0;

    const scheduleBadges = () => {
      if (badgesThrottleRef.current !== null) return;
      badgesThrottleRef.current = window.setTimeout(() => {
        badgesThrottleRef.current = null;
        void refreshBadges();
      }, 2500);
    };

    const connect = () => {
      if (disposed) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const myConnId = ++connId;
      const myController = new AbortController();
      controller = myController;
      const reconnecting = hadConnectedRef.current;
      setSseStatus(attempt === 0 && !reconnecting ? 'connecting' : 'reconnecting');
      void client
        .streamAdminEvents({
          signal: myController.signal,
          // Last-Event-ID refers to the audit seq only (non-audit events carry no SSE id).
          lastEventId: reconnecting ? lastAuditSeqRef.current : undefined,
          onConnected: () => {
            if (disposed || myConnId !== connId) return;
            attempt = 0;
            setSseStatus('connected');
            const wasReconnect = hadConnectedRef.current;
            hadConnectedRef.current = true;
            // Catch up badges once the stream is live again.
            scheduleBadges();
            if (wasReconnect) {
              sseListenersRef.current.forEach((listener) => {
                try {
                  listener({ event: SSE_RECONNECT_EVENT, data: null });
                } catch {
                  // listener errors must never break the stream
                }
              });
            }
          },
          onAnyEvent: (ev) => {
            if (disposed || myConnId !== connId) return;
            // Invalidate cached list GETs for the affected resource so partial refetches stay fresh (#4).
            if (ev.event !== 'badges' && ev.event !== SSE_RECONNECT_EVENT) {
              const c = clientRef.current;
              if (c) {
                for (const prefix of invalidatePrefixesForEvent(ev.event)) c.invalidate(prefix);
              }
              if (ev.event === 'audit') {
                const data = ev.data as { seq?: number } | null;
                if (data && typeof data.seq === 'number') lastAuditSeqRef.current = data.seq;
              }
            }
            if (ev.event === 'badges' && ev.data && typeof ev.data === 'object') {
              applyBadges(ev.data as Partial<AdminBadges>);
            } else if (shouldRefreshBadgesForEvent(ev.event)) {
              // Covers the 14 typed domain events (mail/call/board/file/approval/stop/sign/
              // pairing/principal/settings/ai_task/guide/session/transfer) plus activity/screen_log/job.
              scheduleBadges();
            } else if (ev.event === 'audit') {
              // v0.2.0 emits every event (including non-badge ones) as audit; keep counts fresh.
              const data = ev.data as { action?: string } | null;
              if (!data || !data.action || !data.action.startsWith('admin.')) scheduleBadges();
            }
            sseListenersRef.current.forEach((listener) => {
              try {
                listener(ev);
              } catch {
                // listener errors must never break the stream
              }
            });
          },
          onError: () => {
            // handled in finally below
          },
        })
        .catch(() => {
          // handled in finally below
        })
        .finally(() => {
          if (disposed || myConnId !== connId) return;
          setSseStatus('reconnecting');
          attempt += 1;
          const delay = Math.min(30_000, 1000 * Math.pow(2, Math.min(attempt - 1, 5))) + Math.random() * 400;
          reconnectTimer = window.setTimeout(connect, delay);
        });
    };

    sseReconnectRef.current = () => {
      if (disposed) return;
      if (sseStatusRef.current === 'connected') return;
      attempt = 0;
      // Abort the stale stream; its finally() is ignored because connId advanced in connect().
      controller?.abort();
      connect();
    };

    connect();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (sseStatusRef.current !== 'connected') sseReconnectRef.current?.();
        void refreshBadges();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      sseReconnectRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (badgesThrottleRef.current !== null) {
        window.clearTimeout(badgesThrottleRef.current);
        badgesThrottleRef.current = null;
      }
      controller?.abort();
    };
  }, [client, isLocked, applyBadges, refreshBadges]);

  // 60s polling fallback ONLY while SSE is disconnected and the tab is visible (#19).
  // Stopped entirely while the stream is connected or the tab is hidden.
  useEffect(() => {
    if (!client || isLocked || sseStatus === 'connected') return;
    let timer: number | null = null;
    const start = () => {
      if (timer === null) timer = window.setInterval(() => void refreshBadges(), 60_000);
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        start();
        void refreshBadges();
      } else {
        stop();
      }
    };
    onVis();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      stop();
    };
  }, [client, isLocked, sseStatus, refreshBadges]);

  // Proactive reauth: refresh 30s before reauthValidUntil while unlocked & tab visible,
  // preventing 403 reauth_required storms and keeping the SSE stream alive.
  useEffect(() => {
    if (!client || isLocked) return;
    const maybeProactive = () => {
      if (document.visibilityState !== 'visible') return;
      const iso = reauthValidUntilRef.current;
      if (!iso) return;
      const until = Date.parse(iso);
      if (!Number.isFinite(until)) return;
      const remaining = until - Date.now();
      if (remaining > 30_000 || remaining < -120_000) return;
      if (lockedAtRef.current !== null || !unlockedKeysRef.current) return;
      const now = Date.now();
      if (now - lastProactiveReauthAttemptRef.current < 10_000) return;
      if (now - lastAuthAtRef.current >= maxSessionAuthSec * 1000) return;
      lastProactiveReauthAttemptRef.current = now;
      void runSilentReauthRef.current?.().then((ok) => {
        if (ok) sseReconnectRef.current?.();
      });
    };
    const timer = window.setInterval(maybeProactive, 5000);
    const onVis = () => maybeProactive();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [client, isLocked, maxSessionAuthSec]);

  // Reauth promise modal flow (manual or post-lock)
  const triggerReauthModal = useCallback((reason?: string) => {
    if (reauthResolverRef.current) {
      return Promise.resolve(false);
    }
    setPendingReauth({ open: true, reason });
    return new Promise<boolean>((resolve) => {
      reauthResolverRef.current = resolve;
    });
  }, []);

  // Silent Hub reauth while user is actively unlocked inside the 30-min window
  const runSilentHubReauth = useCallback(async (): Promise<boolean> => {
    const c = clientRef.current;
    if (!c || lockedAtRef.current !== null || !unlockedKeysRef.current) {
      return triggerReauthModal('本人確認の有効期限が切れました。パスフレーズで再認証してください。');
    }
    if (Date.now() - lastAuthAtRef.current >= maxSessionAuthSec * 1000) {
      return false;
    }
    if (silentReauthPromiseRef.current) {
      return silentReauthPromiseRef.current;
    }
    const task = (async () => {
      try {
        const res = await c.reauth();
        reauthValidUntilRef.current = res.valid_until;
        setReauthValidUntil(res.valid_until);
        c.noteReauthValidUntil?.(res.valid_until);
        return true;
      } catch {
        return false;
      } finally {
        silentReauthPromiseRef.current = null;
      }
    })();
    silentReauthPromiseRef.current = task;
    return task;
  }, [maxSessionAuthSec, triggerReauthModal]);
  runSilentReauthRef.current = runSilentHubReauth;

  const confirmReauth = useCallback(
    async (passphrase?: string) => {
      const c = clientRef.current;
      const prof = activeProfileRef.current;
      if (!c) return;
      if (!c.isSandbox && prof) {
        if (!passphrase) {
          throw new Error('本人確認のためパスフレーズを入力してください。');
        }
        await decryptKeyProfile(prof, passphrase);
      }
      const res = await c.reauth();
      const now = Date.now();
      lastAuthAtRef.current = now;
      lastActivityRef.current = now;
      setMaxAuthLeftSec(maxSessionAuthSec);
      setIdleLockLeftSec(autoLockSec);
      reauthValidUntilRef.current = res.valid_until;
      setReauthValidUntil(res.valid_until);
      c.noteReauthValidUntil?.(res.valid_until);
      setPendingReauth({ open: false });
      const resolve = reauthResolverRef.current;
      reauthResolverRef.current = null;
      resolve?.(true);
      pushToast({ tone: 'success', title: '本人確認を更新しました' });
    },
    [autoLockSec, maxSessionAuthSec, pushToast],
  );

  const cancelReauth = useCallback(() => {
    setPendingReauth({ open: false });
    const resolve = reauthResolverRef.current;
    reauthResolverRef.current = null;
    resolve?.(false);
  }, []);

  const lockScreen = useCallback(
    (reason: LockReason = 'manual') => {
      if (!clientRef.current || lockedAtRef.current !== null) return;
      lockedAtRef.current = Date.now();
      setIsLocked(true);
      setLockReason(reason);
      setLockedWipeLeftSec(lockedWipeSec);
      setPendingReauth({ open: false });
      reauthResolverRef.current?.(false);
      reauthResolverRef.current = null;
    },
    [lockedWipeSec],
  );

  const lockSession = useCallback(
    async (opts?: { callLogout?: boolean; silent?: boolean; reasonText?: string }) => {
      const c = clientRef.current;
      if (opts?.callLogout && c && !c.isSandbox) {
        try {
          await c.logout();
        } catch {
          // ignore network errors on logout
        }
      }
      unlockedKeysRef.current = null;
      lockedAtRef.current = null;
      setIsLocked(false);
      setLockReason(null);
      setClient(null);
      setActiveProfile(null);
      setSessionExpiresAt(null);
      setReauthValidUntil(null);
      reauthValidUntilRef.current = null;
      setPendingReauth({ open: false });
      setSessionExpired(false);
      reauthResolverRef.current?.(false);
      reauthResolverRef.current = null;
      silentReauthPromiseRef.current = null;
      if (!opts?.silent) {
        pushToast({
          tone: 'info',
          title: 'セッションを終了しました',
          detail: opts?.reasonText || 'メモリ上の鍵とトークンを消去しました。',
        });
      }
    },
    [pushToast],
  );

  const unlockScreen = useCallback(
    async (passphrase?: string) => {
      const c = clientRef.current;
      const prof = activeProfileRef.current;
      if (!c) return;
      if (!c.isSandbox && prof) {
        if (!passphrase) {
          throw new Error('ロック解除のためパスフレーズを入力してください。');
        }
        await decryptKeyProfile(prof, passphrase);
      }
      try {
        const res = await c.reauth();
        reauthValidUntilRef.current = res.valid_until;
        setReauthValidUntil(res.valid_until);
        c.noteReauthValidUntil?.(res.valid_until);
      } catch {
        // Hub reauth failure should not block local unlock if session token is still valid;
        // next protected call will re-attempt silent reauth.
      }
      const now = Date.now();
      lockedAtRef.current = null;
      lastActivityRef.current = now;
      lastAuthAtRef.current = now;
      setIsLocked(false);
      setLockReason(null);
      setIdleLockLeftSec(autoLockSec);
      setMaxAuthLeftSec(maxSessionAuthSec);
      setLockedWipeLeftSec(lockedWipeSec);
    },
    [autoLockSec, lockedWipeSec, maxSessionAuthSec],
  );

  // 2-min idle lock / 30-min active max lock / 1-min locked wipe state machine
  useEffect(() => {
    if (!client) return;
    const nowInit = Date.now();
    if (lockedAtRef.current === null) {
      lastActivityRef.current = nowInit;
    }
    const bump = () => {
      if (lockedAtRef.current !== null) return;
      lastActivityRef.current = Date.now();
    };
    window.addEventListener('pointerdown', bump, { passive: true });
    window.addEventListener('keydown', bump, { passive: true });
    window.addEventListener('scroll', bump, { passive: true, capture: true });

    const interval = window.setInterval(() => {
      const status = computeLockDecision({
        nowMs: Date.now(),
        lastActivityMs: lastActivityRef.current,
        lastAuthMs: lastAuthAtRef.current,
        lockedAtMs: lockedAtRef.current,
        idleLockSec: autoLockSec,
        maxSessionAuthSec,
        lockedWipeSec,
      });
      setIdleLockLeftSec(status.idleLeftSec);
      setMaxAuthLeftSec(status.maxAuthLeftSec);
      setLockedWipeLeftSec(status.wipeLeftSec);

      if (status.shouldWipe) {
        void lockSession({
          callLogout: true,
          silent: false,
          reasonText: `ロック後 ${Math.round(lockedWipeSec)} 秒経過したため、メモリ上の鍵とトークンを消去しました。`,
        });
      } else if (status.shouldLock && lockedAtRef.current === null) {
        lockScreen(status.reason ?? 'idle');
      }
    }, 1000);

    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      window.removeEventListener('scroll', bump, true);
      window.clearInterval(interval);
    };
  }, [client, autoLockSec, maxSessionAuthSec, lockedWipeSec, lockScreen, lockSession]);

  const finishAuthRedirect = useCallback(() => {
    const ret = returnAfterAuthRef.current;
    returnAfterAuthRef.current = null;
    if (ret) {
      navigate(ret, { replace: true });
    } else if (route.path === '/login') {
      navigate('/', { replace: true });
    }
  }, [navigate, route.path]);

  const attachLiveClient = useCallback(
    (profile: KeyProfile, keys: UnlockedKeyMaterial, token: string, expiresAt: string) => {
      unlockedKeysRef.current = keys;
      const now = Date.now();
      lastActivityRef.current = now;
      lastAuthAtRef.current = now;
      lockedAtRef.current = null;
      setIsLocked(false);
      setLockReason(null);
      setIdleLockLeftSec(autoLockSec);
      setMaxAuthLeftSec(maxSessionAuthSec);
      setLockedWipeLeftSec(lockedWipeSec);

      const api = new McpHubApiClient({
        hubUrl: profile.hubUrl,
        clientId: profile.clientId,
        keys,
        token,
        onReauthRequired: () => runSilentHubReauth(),
        onUnauthorized: () => setSessionExpired(true),
      });
      setActiveProfile(profile);
      setClient(api);
      setSessionExpired(false);
      setSessionExpiresAt(expiresAt);
      const initialReauthUntil = new Date(now + 5 * 60_000).toISOString();
      reauthValidUntilRef.current = initialReauthUntil;
      setReauthValidUntil(initialReauthUntil);
      api.noteReauthValidUntil(initialReauthUntil);
      setLastProfileId(profile.id);
      finishAuthRedirect();
    },
    [autoLockSec, finishAuthRedirect, lockedWipeSec, maxSessionAuthSec, runSilentHubReauth],
  );

  const unlockAndLogin = useCallback(
    async (profileId: string, passphrase: string) => {
      const target = profiles.find((p) => p.id === profileId);
      if (!target) throw new Error('指定された鍵プロファイルが見つかりません。');
      const keys = await decryptKeyProfile(target, passphrase);
      const login = await loginWithKeys({
        hubUrl: target.hubUrl,
        clientId: target.clientId,
        keys,
      });
      attachLiveClient(target, keys, login.token, login.expires_at);
      pushToast({ tone: 'success', title: 'ログインしました', detail: `${target.name} · ${target.hubUrl}` });
    },
    [attachLiveClient, profiles, pushToast],
  );

  const beginPairing = useCallback(async (params: { hubUrl: string; name: string; passphrase: string }) => {
    const normalized = normalizeHubUrl(params.hubUrl);
    if (!normalized.ok) throw new Error(normalized.error);
    if (!params.name.trim()) throw new Error('クライアント名を入力してください。');
    if (params.passphrase.length < 8) throw new Error('パスフレーズは8文字以上で設定してください。');

    const keys = await generateKeyPairMaterial();
    const res = await startClientPairing({ hubUrl: normalized.url, name: params.name, keys });
    const draft = await encryptKeyProfile({
      hubUrl: normalized.url,
      clientId: 'pending',
      name: params.name.trim(),
      passphrase: params.passphrase,
      keys,
    });
    return { pairingId: res.id, code: res.code, pollSecret: res.poll_secret, draft };
  }, []);

  const checkPairing = useCallback(
    async (params: {
      hubUrl: string;
      pairingId: string;
      pollSecret: string;
      draft: KeyProfile;
      passphrase?: string;
    }) => {
      const res = await pollClientPairing({
        hubUrl: params.hubUrl,
        pairingId: params.pairingId,
        pollSecret: params.pollSecret,
      });
      if (res.client_id) {
        const saved: KeyProfile = { ...params.draft, clientId: res.client_id };
        await saveKeyProfile(saved);
        await refreshProfiles();
        if (params.passphrase) {
          try {
            const keys = await decryptKeyProfile(saved, params.passphrase);
            const login = await loginWithKeys({ hubUrl: saved.hubUrl, clientId: saved.clientId, keys });
            attachLiveClient(saved, keys, login.token, login.expires_at);
            pushToast({ tone: 'success', title: '登録が承認され、ログインしました', detail: `${saved.name} · ${saved.hubUrl}` });
          } catch (err) {
            pushToast({
              tone: 'warning',
              title: '登録は承認されましたが自動ログインできませんでした',
              detail: err instanceof Error ? err.message : 'ロック解除からログインしてください。',
            });
          }
        } else {
          pushToast({ tone: 'success', title: 'ペアリングが承認されました', detail: 'パスフレーズでロック解除してください。' });
        }
        return { completed: true, profile: saved };
      }
      return { completed: false };
    },
    [attachLiveClient, pushToast, refreshProfiles],
  );

  const enterSandbox = useCallback(() => {
    const sandbox = new SandboxHubClient();
    const now = Date.now();
    lastActivityRef.current = now;
    lastAuthAtRef.current = now;
    lockedAtRef.current = null;
    setIsLocked(false);
    setLockReason(null);
    setIdleLockLeftSec(autoLockSec);
    setMaxAuthLeftSec(maxSessionAuthSec);
    setLockedWipeLeftSec(lockedWipeSec);
    setActiveProfile(null);
    setClient(sandbox);
    setSessionExpired(false);
    setSessionExpiresAt(new Date(now + 12 * 3600_000).toISOString());
    const sandboxReauthUntil = new Date(now + 5 * 60_000).toISOString();
    reauthValidUntilRef.current = sandboxReauthUntil;
    setReauthValidUntil(sandboxReauthUntil);
    finishAuthRedirect();
    pushToast({
      tone: 'info',
      title: 'サンドボックスモードで開きました',
      detail: '実 Hub には接続していないプレビュー状態（サンプルデータ）です。',
    });
  }, [autoLockSec, finishAuthRedirect, lockedWipeSec, maxSessionAuthSec, pushToast]);

  // Sandbox is hidden from the entry screen; reachable only via an explicit ?sandbox=1 URL (#17).
  const sandboxAutoOpenedRef = useRef(false);
  useEffect(() => {
    if (client || sandboxAutoOpenedRef.current) return;
    const params = new URLSearchParams(route.search);
    if (params.get('sandbox') === '1') {
      sandboxAutoOpenedRef.current = true;
      enterSandbox();
    }
  }, [client, route.search, enterSandbox]);

  // Pagehide best-effort logout (#3): pre-sign a logout ticket while alive, fire keepalive on unload.
  useEffect(() => {
    if (!client || client.isSandbox) return;
    const api = client as HubClientAdapter & {
      prepareLogoutKeepalive?: () => Promise<void>;
      logoutKeepalive?: () => boolean;
    };
    let stopped = false;
    const prepare = () => {
      if (stopped) return;
      void api.prepareLogoutKeepalive?.().catch(() => undefined);
    };
    prepare();
    const timer = window.setInterval(prepare, 20_000);
    const onPageHide = (ev: PageTransitionEvent) => {
      // bfcache keeps the page alive and restorable — keep the session there.
      if (ev.persisted) return;
      api.logoutKeepalive?.();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [client]);

  const acknowledgeSessionExpired = useCallback(() => setSessionExpired(false), []);

  const removeProfile = useCallback(
    async (id: string) => {
      await deleteKeyProfile(id);
      if (getLastProfileId() === id) setLastProfileId(null);
      if (activeProfileRef.current?.id === id) {
        await lockSession({ callLogout: true, silent: true });
      }
      await refreshProfiles();
      pushToast({ tone: 'info', title: '鍵プロファイルを削除しました' });
    },
    [lockSession, pushToast, refreshProfiles],
  );

  const importBackupJson = useCallback(
    async (jsonText: string) => {
      const parsed = parseBackupBundle(jsonText);
      const norm = normalizeHubUrl(parsed.hubUrl);
      if (!norm.ok) throw new Error(norm.error);
      const cleanProfile = { ...parsed, hubUrl: norm.url };
      await saveKeyProfile(cleanProfile);
      await refreshProfiles();
      pushToast({ tone: 'success', title: 'バックアップを読み込みました', detail: cleanProfile.name });
      return cleanProfile;
    },
    [pushToast, refreshProfiles],
  );

  const changePassphrase = useCallback(
    async (profileId: string, currentPassphrase: string, newPassphrase: string) => {
      if (newPassphrase.length < 8) throw new Error('新しいパスフレーズは8文字以上で設定してください。');
      const target = profiles.find((p) => p.id === profileId);
      if (!target) throw new Error('プロファイルが見つかりません。');
      const keys = await decryptKeyProfile(target, currentPassphrase);
      const updated = await encryptKeyProfile({
        id: target.id,
        hubUrl: target.hubUrl,
        clientId: target.clientId,
        name: target.name,
        passphrase: newPassphrase,
        keys,
        createdAt: target.createdAt,
      });
      await saveKeyProfile(updated);
      await refreshProfiles();
      if (activeProfileRef.current?.id === target.id) setActiveProfile(updated);
      pushToast({ tone: 'success', title: 'パスフレーズを変更し、鍵を再暗号化しました' });
    },
    [profiles, pushToast, refreshProfiles],
  );

  const value = useMemo<HubContextValue>(
    () => ({
      route,
      navigate,
      theme,
      resolvedDark,
      setTheme,
      profiles,
      profilesLoaded,
      activeProfile,
      client,
      isAuthenticated: Boolean(client),
      isLocked,
      lockReason,
      isSandbox: Boolean(client?.isSandbox),
      sessionExpiresAt,
      reauthValidUntil,
      autoLockSec,
      setAutoLockSec,
      maxSessionAuthSec,
      setMaxSessionAuthSec,
      lockedWipeSec,
      setLockedWipeSec,
      idleLockLeftSec,
      maxAuthLeftSec,
      lockedWipeLeftSec,
      unlockAndLogin,
      beginPairing,
      checkPairing,
      enterSandbox,
      sessionExpired,
      acknowledgeSessionExpired,
      lockScreen,
      unlockScreen,
      lockSession,
      triggerReauthModal,
      confirmReauth,
      cancelReauth,
      pendingReauth,
      refreshProfiles,
      removeProfile,
      importBackupJson,
      changePassphrase,
      pendingApprovalsCount,
      activeStopsCount,
      badges,
      refreshBadges,
      sseStatus,
      subscribeEvents,
      allPrincipals,
      ownerPrincipal,
      ownerGrants,
      ownerGrantsLoaded,
      refreshDirectory,
      grantOwnerPermissions,
      resolveEntity,
      formatEntityLabel,
      toasts,
      pushToast,
      dismissToast,
      handleError,
      hubMeta,
      refreshMeta,
    }),
    [
      route,
      navigate,
      theme,
      resolvedDark,
      setTheme,
      profiles,
      profilesLoaded,
      activeProfile,
      client,
      isLocked,
      lockReason,
      sessionExpiresAt,
      reauthValidUntil,
      autoLockSec,
      setAutoLockSec,
      maxSessionAuthSec,
      setMaxSessionAuthSec,
      lockedWipeSec,
      setLockedWipeSec,
      idleLockLeftSec,
      maxAuthLeftSec,
      lockedWipeLeftSec,
      unlockAndLogin,
      beginPairing,
      checkPairing,
      enterSandbox,
      sessionExpired,
      acknowledgeSessionExpired,
      lockScreen,
      unlockScreen,
      lockSession,
      triggerReauthModal,
      confirmReauth,
      cancelReauth,
      pendingReauth,
      refreshProfiles,
      removeProfile,
      importBackupJson,
      changePassphrase,
      pendingApprovalsCount,
      activeStopsCount,
      badges,
      refreshBadges,
      sseStatus,
      subscribeEvents,
      allPrincipals,
      ownerPrincipal,
      ownerGrants,
      ownerGrantsLoaded,
      refreshDirectory,
      grantOwnerPermissions,
      resolveEntity,
      formatEntityLabel,
      toasts,
      pushToast,
      dismissToast,
      handleError,
      hubMeta,
      refreshMeta,
    ],
  );

  return <HubContext.Provider value={value}>{children}</HubContext.Provider>;
}

export function useHub(): HubContextValue {
  const ctx = useContext(HubContext);
  if (!ctx) throw new Error('useHub must be used within HubProvider');
  return ctx;
}
