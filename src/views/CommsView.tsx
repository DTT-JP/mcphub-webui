import { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, MessageSquare, Pin, RefreshCw, Send, ShieldAlert, Trash2, Unlock } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { HubApiError } from '../lib/api';
import { parseDomainSsePayload } from '../lib/sse';
import {
  buildCreateCallPayload,
  filterAuditByPrefixes,
  formatDateTime,
  formatInputActionSummary,
  isUnsupportedApiError,
} from '../lib/rules';
import { getRouteParam, parseDetailRef, withRouteParams } from '../lib/route';
import {
  CALL_KIND_LABELS,
  CALL_KINDS,
  MAIL_PRIORITIES,
  MAIL_REF_TYPES,
  MAIL_STATUS_TAGS,
  URGENCY_OPTIONS,
  type AdminMailDetail,
  type AdminMailItem,
  type AuditEntry,
  type BoardThreadDetail,
  type BoardThreadItem,
  type CallItem,
  type CallKind,
  type Cursor,
  type MailPriority,
  type MailRef,
  type MailStatusTag,
  type Principal,
  type SharedFileItem,
  type Urgency,
} from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { RefLink } from '../components/RefLink';
import { EntityName } from '../components/EntityName';
import {
  Button,
  EmptyState,
  ErrorNotice,
  Field,
  inputClass,
  PageHeader,
  SegmentedTabs,
  SkeletonRows,
  StatusText,
  textareaClass,
} from '../components/ui';

type CommsTab = 'calls' | 'mail' | 'board' | 'activity';

const CALL_STATE_LABELS: Record<string, string> = {
  pending: '未対応',
  claimed: '対応中',
  done: '完了',
  failed: '失敗',
  cancelled: '取り消し',
  expired: '期限切れ',
};

const URGENCY_LABELS: Record<string, string> = {
  low: '低',
  normal: '通常',
  high: '高',
  urgent: '緊急',
};

function labelCallState(state: string): string {
  return CALL_STATE_LABELS[state] ?? state;
}

function labelUrgency(u: string): string {
  return URGENCY_LABELS[u] ? `${URGENCY_LABELS[u]}（${u}）` : u;
}

function RecipientCsvPicker({
  id,
  label,
  value,
  onChange,
  candidates,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  candidates: Principal[];
}) {
  const ids = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const nameOf = (pid: string) => candidates.find((p) => p.id === pid)?.name ?? pid;
  return (
    <Field label={label} htmlFor={id}>
      <div
        id={id}
        className="flex flex-wrap gap-1.5 min-h-[40px] items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5"
      >
        {ids.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">なし</span>
        ) : (
          ids.map((pid) => (
            <button
              key={pid}
              type="button"
              title={`外す: ${pid}`}
              onClick={() => onChange(ids.filter((x) => x !== pid).join(', '))}
              className="inline-flex items-center gap-1 rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-200"
            >
              {nameOf(pid)} ×
            </button>
          ))
        )}
        <select
          aria-label={`${label} に追加する主体`}
          value=""
          onChange={(e) => {
            const pid = e.target.value;
            if (!pid || ids.includes(pid)) return;
            onChange([...ids, pid].join(', '));
          }}
          className="text-xs bg-transparent border-0 outline-none text-slate-600 dark:text-slate-300 ml-auto"
        >
          <option value="">＋ 追加...</option>
          {candidates.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
    </Field>
  );
}

export function CommsView() {
  const { client, route, navigate, grantOwnerPermissions, refreshDirectory, refreshBadges, pushToast, handleError } = useHub();
  const tabParam = getRouteParam(route.search, 'tab');
  const initialTab: CommsTab = tabParam === 'mail' || tabParam === 'board' || tabParam === 'activity' ? tabParam : 'calls';
  const [tab, setTab] = useState<CommsTab>(initialTab);
  const hasInitialLoadedRef = useRef(false);
  const [calls, setCalls] = useState<CallItem[]>([]);
  const [adminMail, setAdminMail] = useState<AdminMailItem[]>([]);
  const [mailDetail, setMailDetail] = useState<AdminMailDetail | null>(null);
  const [mailDetailLoading, setMailDetailLoading] = useState(false);
  const [threads, setThreads] = useState<BoardThreadItem[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState('');
  const [threadDetail, setThreadDetail] = useState<BoardThreadDetail | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [principals, setPrincipals] = useState<Principal[]>([]);
  const [sharedFiles, setSharedFiles] = useState<SharedFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [v016Fallback, setV016Fallback] = useState(false);
  const [mailForbidden, setMailForbidden] = useState(false);
  const [callForbidden, setCallForbidden] = useState(false);
  const [granting, setGranting] = useState(false);

  // pagination cursors (desc order -> before cursor)
  const [loadingMoreKind, setLoadingMoreKind] = useState<'calls' | 'mail' | 'board' | 'activity' | null>(null);
  const [callsHasMore, setCallsHasMore] = useState(false);
  const [callsNextBefore, setCallsNextBefore] = useState<Cursor | undefined>(undefined);
  const [mailHasMore, setMailHasMore] = useState(false);
  const [mailNextBefore, setMailNextBefore] = useState<Cursor | undefined>(undefined);
  const [threadsHasMore, setThreadsHasMore] = useState(false);
  const [threadsNextBefore, setThreadsNextBefore] = useState<Cursor | undefined>(undefined);

  // lazy audit tab
  const auditLoadedRef = useRef(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditNextBefore, setAuditNextBefore] = useState<Cursor | undefined>(undefined);

  // confirm modal for force cancel
  const [cancelCallTarget, setCancelCallTarget] = useState<CallItem | null>(null);
  const [cancelingCall, setCancelingCall] = useState(false);

  // deep-link focus ids
  const [focusCallId, setFocusCallId] = useState('');
  const [focusPostId, setFocusPostId] = useState('');

  // attachment preview
  const [previewAttachment, setPreviewAttachment] = useState<SharedFileItem | null>(null);

  // Create call form
  const [callTarget, setCallTarget] = useState('');
  const [callUrgency, setCallUrgency] = useState<Urgency>('normal');
  const [callKind, setCallKind] = useState<CallKind>('task');
  const [callDetailRef, setCallDetailRef] = useState('');
  const [callStatusFilter, setCallStatusFilter] = useState<string>('all');
  const [callQuery, setCallQuery] = useState('');

  // Send mail / mail-and-call form (v0.1.8 cc/bcc/priority/status_tag/notify/refs/thread)
  const [selectedMailId, setSelectedMailId] = useState('');
  const [mailTo, setMailTo] = useState('');
  const [mailCc, setMailCc] = useState('');
  const [mailBcc, setMailBcc] = useState('');
  const [mailSubject, setMailSubject] = useState('');
  const [mailBody, setMailBody] = useState('');
  const [mailUrgency, setMailUrgency] = useState<Urgency>('normal');
  const [mailPriority, setMailPriority] = useState<MailPriority>('normal');
  const [mailStatusTag, setMailStatusTag] = useState<MailStatusTag>('');
  const [mailNotifyTo, setMailNotifyTo] = useState(true);
  const [mailNotifyCc, setMailNotifyCc] = useState(false);
  const [mailNotifyBcc, setMailNotifyBcc] = useState(false);
  const [mailThreadId, setMailThreadId] = useState('');
  const [mailReplyTo, setMailReplyTo] = useState('');
  const [mailRefs, setMailRefs] = useState<MailRef[]>([]);
  const [mailAlsoCall, setMailAlsoCall] = useState(true);
  const [mailAttachments, setMailAttachments] = useState<string[]>([]);

  // Board forms
  const [newThreadTitle, setNewThreadTitle] = useState('');
  const [newThreadBody, setNewThreadBody] = useState('');
  const [newThreadUrgency, setNewThreadUrgency] = useState<Urgency>('normal');
  const [newThreadNotify, setNewThreadNotify] = useState<string[]>([]);
  const [replyBody, setReplyBody] = useState('');
  const [replyUrgency, setReplyUrgency] = useState<Urgency>('normal');
  const [replyNotify, setReplyNotify] = useState<string[]>([]);
  const [showNewThread, setShowNewThread] = useState(false);
  const [deleteThreadTarget, setDeleteThreadTarget] = useState<BoardThreadItem | null>(null);
  const [deletingThread, setDeletingThread] = useState(false);

  // Hub's legacy claim_id cache
  const [claimIds, setClaimIds] = useState<Record<string, string>>({});

  const receivablePrincipals = useMemo(
    () => principals.filter((p) => p.kind !== 'device' && !p.disabled),
    [principals],
  );

  const visibleCalls = useMemo(() => {
    const q = callQuery.trim().toLowerCase();
    return calls.filter((c) => {
      if (callStatusFilter !== 'all' && c.state !== callStatusFilter) return false;
      if (!q) return true;
      return (
        c.id.toLowerCase().includes(q) ||
        (c.detail_ref || '').toLowerCase().includes(q) ||
        (c.result_ref || '').toLowerCase().includes(q) ||
        (c.kind || '').toLowerCase().includes(q) ||
        (c.creator_name || '').toLowerCase().includes(q) ||
        (c.target_name || '').toLowerCase().includes(q)
      );
    });
  }, [calls, callStatusFilter, callQuery]);

  const activityEntries = useMemo(
    () =>
      filterAuditByPrefixes(audit, ['call.', 'mail.', 'board.', 'file.', 'approval.', 'admin.mail', 'admin.calls', 'admin.board'])
        .slice()
        .sort((a, b) => b.seq - a.seq),
    [audit],
  );

  const loadMailDetail = async (id: string, opts?: { skipCache?: boolean }) => {
    if (!client || !id) return;
    setMailDetailLoading(true);
    try {
      const detail = await client.getAdminMail(id, opts);
      setMailDetail(detail);
      // Ensure deep-linked mails that are not in the current page still appear in the list.
      setAdminMail((prev) => {
        if (prev.some((m) => m.id === detail.id)) return prev;
        const excerpt = detail.body.length > 120 ? `${detail.body.slice(0, 120)}...` : detail.body;
        return [
          {
            seq: detail.seq,
            id: detail.id,
            sender_id: detail.sender_id,
            sender_name: detail.sender_name,
            from_id: detail.from_id,
            subject: detail.subject,
            excerpt,
            reply_to: detail.reply_to,
            reply_to_subject: detail.reply_to_subject,
            urgency: detail.urgency,
            thread_id: detail.thread_id,
            priority: detail.priority,
            status_tag: detail.status_tag,
            refs: detail.refs,
            sent_at: detail.sent_at,
            attachment_ids: detail.attachment_ids,
            attachments: detail.attachments,
            recipients: (detail.recipients ?? []).map((r) => r.principal_id),
            to: detail.to,
            cc: detail.cc,
            bcc: detail.bcc,
            created_at: detail.created_at,
          },
          ...prev,
        ];
      });
    } catch {
      setMailDetail(null);
    } finally {
      setMailDetailLoading(false);
    }
  };

  const loadThreadDetail = async (id: string, opts?: { skipCache?: boolean }) => {
    if (!client || !id) return;
    setThreadLoading(true);
    try {
      const detail = await client.getBoardThread(id, 0, opts);
      setThreadDetail(detail);
    } catch (err) {
      handleError(err);
      setThreadDetail(null);
    } finally {
      setThreadLoading(false);
    }
  };

  const applyCalls = (incoming: CallItem[], append: boolean) => {
    setCalls((prev) => {
      const base = append ? prev : [];
      const seen = new Set(base.map((x) => x.id));
      const merged = [...base, ...incoming.filter((x) => !seen.has(x.id))];
      return merged.sort((a, b) => b.seq - a.seq);
    });
  };

  const loadCalls = async (append = false, opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (append) setLoadingMoreKind('calls');
    try {
      let res;
      try {
        res = await client.listAdminCalls({ order: 'desc', limit: 50, before: append ? callsNextBefore : undefined }, opts);
      } catch (err) {
        if (!isUnsupportedApiError(err)) throw err;
        setV016Fallback(true);
        res = await client.listCalls({ order: 'desc', limit: 50, before: append ? callsNextBefore : undefined }, opts);
      }
      const items = [...(res.items ?? [])].sort((a, b) => b.seq - a.seq);
      applyCalls(items, append);
      setCallsHasMore(Boolean(res.has_more));
      setCallsNextBefore(res.next_before);
    } catch (err) {
      if (append) handleError(err);
      else setError(err instanceof Error ? err.message : '呼び出し一覧の取得に失敗しました。');
    } finally {
      if (append) setLoadingMoreKind(null);
    }
  };

  const loadMail = async (append = false, opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (append) setLoadingMoreKind('mail');
    try {
      let items: AdminMailItem[] = [];
      let more = false;
      let nextBefore: Cursor | undefined;
      try {
        const res = await client.listAdminMail({ order: 'desc', limit: 50, before: append ? mailNextBefore : undefined }, opts);
        items = res.items ?? [];
        more = Boolean(res.has_more);
        nextBefore = res.next_before;
      } catch (err) {
        if (!isUnsupportedApiError(err)) throw err;
        setV016Fallback(true);
        const legacy = await client.listMail({ order: 'desc', limit: 50, before: append ? mailNextBefore : undefined }, opts);
        items = legacy.items.map((m) => ({
          seq: m.seq,
          id: m.id,
          sender_id: m.sender_id,
          sender_name: m.sender_name,
          subject: m.subject,
          excerpt: m.body.length > 120 ? `${m.body.slice(0, 120)}...` : m.body,
          reply_to: m.reply_to,
          urgency: m.urgency,
          recipients: [],
          created_at: m.created_at,
        }));
        more = Boolean(legacy.has_more);
        nextBefore = legacy.next_before;
      }
      setAdminMail((prev) => {
        if (!append) return items;
        const seen = new Set(prev.map((m) => m.id));
        return [...prev, ...items.filter((m) => !seen.has(m.id))];
      });
      setMailHasMore(more);
      setMailNextBefore(nextBefore);
      if (!append && items.length > 0) {
        const focus = getRouteParam(route.search, 'mail');
        const targetId = focus || selectedMailId || items[0].id;
        setSelectedMailId(targetId);
        if (!v016Fallback || focus) void loadMailDetail(targetId);
      }
    } catch (err) {
      setMailForbidden((prev) => prev || (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')));
      if (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')) {
        setMailForbidden(true);
      } else if (append) {
        handleError(err);
      } else {
        setError(err instanceof Error ? err.message : 'メール一覧の取得に失敗しました。');
      }
    } finally {
      if (append) setLoadingMoreKind(null);
    }
  };

  const loadThreads = async (append = false, opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (append) setLoadingMoreKind('board');
    try {
      const res = await client
        .listBoardThreads({ order: 'desc', limit: 50, before: append ? threadsNextBefore : undefined }, opts)
        .catch((err) => {
          if (!isUnsupportedApiError(err)) throw err;
          return { items: [] as BoardThreadItem[], has_more: false, next_before: undefined, next_after: 0 };
        });
      const items = res.items ?? [];
      setThreads((prev) => {
        if (!append) return items;
        const seen = new Set(prev.map((t) => t.id));
        return [...prev, ...items.filter((t) => !seen.has(t.id))];
      });
      setThreadsHasMore(Boolean(res.has_more));
      setThreadsNextBefore(res.next_before);
      if (!append && items.length > 0) {
        const focusThread = getRouteParam(route.search, 'thread');
        const targetThread = focusThread || selectedThreadId || items[0].id;
        setSelectedThreadId(targetThread);
        void loadThreadDetail(targetThread);
      }
    } catch (err) {
      if (append) handleError(err);
      else setError(err instanceof Error ? err.message : '掲示板の取得に失敗しました。');
    } finally {
      if (append) setLoadingMoreKind(null);
    }
  };

  // Audit tab is lazy-loaded only when opened: single descending page + "もっと読み込む".
  const loadAuditTab = async (append = false, opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (append) setLoadingMoreKind('activity');
    else setAuditLoading(true);
    setAuditError(null);
    try {
      const res = await client.listAudit(
        {
          order: 'desc',
          limit: 200,
          before: append ? auditNextBefore : undefined,
        },
        opts,
      );
      setAudit((prev) => {
        if (!append) return res.items;
        const seen = new Set(prev.map((x) => x.seq));
        return [...prev, ...res.items.filter((x) => !seen.has(x.seq))];
      });
      setAuditHasMore(Boolean(res.has_more));
      setAuditNextBefore(res.next_before);
      auditLoadedRef.current = true;
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : '監査履歴の取得に失敗しました。');
    } finally {
      setAuditLoading(false);
      if (append) setLoadingMoreKind(null);
    }
  };

  // stale-while-revalidate: only show the skeleton on the very first load.
  const load = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (!hasInitialLoadedRef.current) setLoading(true);
    setError(null);
    setMailForbidden(false);
    try {
      const [pr, sf] = await Promise.all([
        client.listPrincipals(opts).catch(() => [] as Principal[]),
        client.listAdminFiles(0, opts).catch(async (err) => {
          if (!isUnsupportedApiError(err)) throw err;
          const legacy = await client.listSharedFiles(0, opts).catch(() => ({ items: [] as SharedFileItem[], next_after: 0 }));
          return legacy.items as SharedFileItem[];
        }),
      ]);
      setPrincipals(pr);
      setSharedFiles(sf);
      await Promise.all([loadCalls(false, opts), loadMail(false, opts), loadThreads(false, opts)]);
      void refreshDirectory();

      const validTargets = pr.filter((p) => p.kind !== 'device' && !p.disabled);
      if (validTargets.length > 0) {
        setCallTarget((prev) =>
          validTargets.some((p) => p.id === prev)
            ? prev
            : (validTargets.find((p) => p.kind === 'ai')?.id ?? validTargets[0].id),
        );
      } else {
        setCallTarget((prev) => prev || 'owner');
      }
      hasInitialLoadedRef.current = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '呼び出し・メールの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // #19: partial refresh per domain event (mail / call / board / file / activity).
  useLiveEvents({
    events: ['mail', 'call', 'board', 'file', 'activity', 'audit'],
    debounceMs: 400,
    reload: (reason, ev) => {
      if (!client) return;
      if (reason === 'event' && ev) {
        if (ev.event === 'mail') {
          const payload = parseDomainSsePayload(ev.data);
          void loadMail(false, { skipCache: true });
          if (payload?.id) {
            if (selectedMailId === payload.id) {
              if (payload.state === 'deleted') {
                setMailDetail(null);
                setSelectedMailId('');
              } else {
                void loadMailDetail(payload.id, { skipCache: true });
              }
            }
          } else if (selectedMailId) {
            void loadMailDetail(selectedMailId, { skipCache: true });
          }
          return;
        }
        if (ev.event === 'call') {
          void loadCalls(false, { skipCache: true });
          return;
        }
        if (ev.event === 'board') {
          const payload = parseDomainSsePayload(ev.data);
          void loadThreads(false, { skipCache: true });
          if (payload?.id && selectedThreadId === payload.id && payload.state !== 'deleted') {
            void loadThreadDetail(payload.id, { skipCache: true });
          } else if (selectedThreadId && payload?.state === 'deleted' && selectedThreadId === payload.id) {
            setSelectedThreadId('');
            setThreadDetail(null);
          } else if (selectedThreadId) {
            void loadThreadDetail(selectedThreadId, { skipCache: true });
          }
          return;
        }
        if (ev.event === 'file') {
          void client
            .listAdminFiles(0, { skipCache: true })
            .then((sf) => setSharedFiles(sf))
            .catch(() => undefined);
          return;
        }
        if ((ev.event === 'activity' || ev.event === 'audit') && auditLoadedRef.current) {
          void loadAuditTab(false, { skipCache: true });
          return;
        }
      }
      // reconnect / visibility catch-up: refetch each comms list's latest page (skipCache).
      void Promise.all([
        loadCalls(false, { skipCache: true }),
        loadMail(false, { skipCache: true }),
        loadThreads(false, { skipCache: true }),
      ]);
      if (auditLoadedRef.current) void loadAuditTab(false, { skipCache: true });
    },
  });

  // Lazy audit tab: fetch the first page only when the tab is opened.
  useEffect(() => {
    if (tab === 'activity' && !auditLoadedRef.current && client) {
      void loadAuditTab(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, client]);

  // ---- Deep links: ?tab=mail&mail=<id>, ?tab=calls&call=<id>, ?tab=board&thread=<id>&post=<id> ----
  const focusMailParam = getRouteParam(route.search, 'mail');
  const focusCallParam = getRouteParam(route.search, 'call');
  const focusThreadParam = getRouteParam(route.search, 'thread');
  const focusPostParam = getRouteParam(route.search, 'post');

  useEffect(() => {
    const tp = getRouteParam(route.search, 'tab');
    if (tp === 'mail' || tp === 'calls' || tp === 'board' || tp === 'activity') {
      setTab(tp as CommsTab);
    }
  }, [route.search]);

  useEffect(() => {
    if (!focusMailParam || !client) return;
    setTab('mail');
    setSelectedMailId(focusMailParam);
    if (!v016Fallback) void loadMailDetail(focusMailParam, { skipCache: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMailParam, client]);

  useEffect(() => {
    if (!focusCallParam || !client) return;
    setTab('calls');
    setFocusCallId(focusCallParam);
    setCalls((prev) => {
      const hit = prev.find((c) => c.id === focusCallParam);
      if (!hit) {
        void client
          .getAdminCall(focusCallParam, { skipCache: true })
          .then((one) => {
            setCalls((cur) => (cur.some((c) => c.id === one.id) ? cur : [one, ...cur].sort((a, b) => b.seq - a.seq)));
          })
          .catch(() => undefined);
      }
      return prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusCallParam, client]);

  useEffect(() => {
    if (!focusThreadParam || !client) return;
    setTab('board');
    setSelectedThreadId(focusThreadParam);
    setFocusPostId(focusPostParam);
    void loadThreadDetail(focusThreadParam, { skipCache: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusThreadParam, focusPostParam, client]);

  useEffect(() => {
    if (tab !== 'calls' || !focusCallParam) return;
    const el = document.getElementById(`call-${focusCallParam}`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [tab, focusCallParam, calls]);

  useEffect(() => {
    if (tab !== 'board' || !focusPostId || !threadDetail) return;
    const el = document.getElementById(`comms-post-${focusPostId}`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [tab, focusPostId, threadDetail]);

  const changeTab = (next: CommsTab) => {
    setTab(next);
    navigate(
      withRouteParams('/comms', route.search, {
        tab: next,
        mail: undefined,
        call: undefined,
        thread: undefined,
        post: undefined,
      }),
      { replace: true },
    );
  };

  const selectMail = (id: string) => {
    setSelectedMailId(id);
    if (!v016Fallback) void loadMailDetail(id);
    navigate(withRouteParams('/comms', route.search, { tab: 'mail', mail: id }), { replace: true });
  };

  const selectThread = (id: string) => {
    setSelectedThreadId(id);
    setFocusPostId('');
    void loadThreadDetail(id);
    navigate(withRouteParams('/comms', route.search, { tab: 'board', thread: id, post: undefined }), { replace: true });
  };

  const handleGrantComms = async () => {
    setGranting(true);
    try {
      const ok = await grantOwnerPermissions(['call.create', 'mail.use']);
      if (ok) {
        setCallForbidden(false);
        // #4: targeted refetch of only the resources affected by call.create / mail.use.
        await Promise.all([loadCalls(false, { skipCache: true }), loadMail(false, { skipCache: true })]);
      }
    } finally {
      setGranting(false);
    }
  };

  const toggleRecipient = (id: string) => {
    const current = mailTo
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    setMailTo(next.join(', '));
  };

  const handleCreateCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client) return;
    const built = buildCreateCallPayload({
      target_id: callTarget,
      kind: callKind,
      urgency: callUrgency,
      detail_ref: callDetailRef,
    });
    if (!built.ok) {
      pushToast({ tone: 'warning', title: '入力内容を確認してください', detail: built.error });
      return;
    }
    try {
      const created = await client.createCall(built.payload);
      setCallDetailRef('');
      setCallForbidden(false);
      pushToast({
        tone: created.downgraded_reason ? 'warning' : 'success',
        title: '呼び出しを作成しました',
        detail: created.downgraded_reason
          ? `要求 ${created.requested_urgency} → ${created.urgency} に調整 (${created.downgraded_reason})`
          : created.expires_at
            ? `期限: ${formatDateTime(created.expires_at)}`
            : undefined,
      });
      await loadCalls(false, { skipCache: true });
      void refreshBadges();
    } catch (err) {
      if (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')) {
        setCallForbidden(true);
      }
      handleError(err);
    }
  };

  const handleAdminCancelCall = async (item: CallItem) => {
    if (!client) return;
    setCancelingCall(true);
    try {
      await client.adminCancelCall(item.id);
      const now = new Date().toISOString();
      setCalls((prev) => prev.map((c) => (c.id === item.id ? { ...c, state: 'cancelled', updated_at: now } : c)));
      pushToast({ tone: 'info', title: '呼び出しを強制取消しました' });
      void refreshBadges();
    } catch (err) {
      handleError(err);
    } finally {
      setCancelingCall(false);
      setCancelCallTarget(null);
    }
  };

  const handleCallAction = async (
    item: CallItem,
    action: 'claim' | 'renew' | 'done' | 'failed' | 'cancel',
  ) => {
    if (!client) return;
    try {
      const knownClaimId = claimIds[item.id] || item.claim_id || '';
      const body =
        action === 'renew' || action === 'done' || action === 'failed'
          ? { claim_id: knownClaimId }
          : {};
      const res = await client.actCall(item.id, action, body);
      if (action === 'claim' && typeof res.claim_id === 'string' && res.claim_id) {
        setClaimIds((prev) => ({ ...prev, [item.id]: String(res.claim_id) }));
      } else if (action === 'done' || action === 'failed' || action === 'cancel') {
        setClaimIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }
      const nextState =
        action === 'claim'
          ? 'claimed'
          : action === 'done'
            ? 'done'
            : action === 'failed'
              ? 'failed'
              : action === 'cancel'
                ? 'cancelled'
                : item.state;
      setCalls((prev) =>
        prev.map((c) =>
          c.id === item.id
            ? {
                ...c,
                state: nextState,
                claim_id: action === 'claim' && typeof res.claim_id === 'string' ? String(res.claim_id) : c.claim_id,
                updated_at: new Date().toISOString(),
              }
            : c,
        ),
      );
      pushToast({ tone: 'info', title: `呼び出しを更新しました（${labelCallState(nextState)}）` });
      void loadCalls(false, { skipCache: true });
      void refreshBadges();
    } catch (err) {
      handleError(err);
    }
  };

  const parseIdList = (raw: string) =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const handleSendMail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !mailTo.trim() || !mailSubject.trim()) return;
    const recipients = parseIdList(mailTo);
    const cc = parseIdList(mailCc);
    const bcc = parseIdList(mailBcc);
    const cleanedRefs = mailRefs
      .filter((r) => r.type && r.id.trim())
      .map((r) => ({ type: r.type, id: r.id.trim(), ...(r.label?.trim() ? { label: r.label.trim() } : {}) }));
    const base = {
      to: recipients,
      cc: cc.length > 0 ? cc : undefined,
      bcc: bcc.length > 0 ? bcc : undefined,
      subject: mailSubject.trim(),
      body: mailBody,
      urgency: mailUrgency,
      priority: mailPriority,
      status_tag: mailStatusTag || undefined,
      thread_id: mailThreadId.trim() || undefined,
      reply_to: mailReplyTo.trim() || undefined,
      attachment_ids: mailAttachments.length > 0 ? mailAttachments : undefined,
      notify_to: mailNotifyTo,
      notify_cc: mailNotifyCc,
      notify_bcc: mailNotifyBcc,
      refs: cleanedRefs.length > 0 ? cleanedRefs : undefined,
    };
    try {
      const res = mailAlsoCall
        ? await client.sendMailAndCall(base)
        : await client.sendMail(base);
      const callCount = res.calls?.length ?? 0;
      pushToast({
        tone: 'success',
        title: mailAlsoCall
          ? `メール＋呼び出し（${callCount}件）を送信しました`
          : 'メールを送信しました',
        detail: res.thread_id ? '同じスレッドに保存されました' : undefined,
      });
      setMailSubject('');
      setMailBody('');
      setMailCc('');
      setMailBcc('');
      setMailStatusTag('');
      setMailThreadId('');
      setMailReplyTo('');
      setMailRefs([]);
      setMailAttachments([]);
      await Promise.all([
        loadMail(false, { skipCache: true }),
        mailAlsoCall ? loadCalls(false, { skipCache: true }) : Promise.resolve(),
      ]);
      void refreshBadges();
    } catch (err) {
      handleError(err);
    }
  };

  const startReplyToMail = (detail: AdminMailDetail | null, summary: AdminMailItem | undefined) => {
    const target = detail?.id ?? summary?.id ?? '';
    if (!target) return;
    setMailReplyTo(target);
    setMailThreadId(detail?.thread_id ?? summary?.thread_id ?? target);
    setMailSubject(`Re: ${detail?.subject || summary?.subject || ''}`);
    const sender = detail?.sender_id || summary?.sender_id || '';
    if (sender && sender !== 'owner_01') setMailTo(sender);
  };

  const toggleNotifyTarget = (
    id: string,
    setter: React.Dispatch<React.SetStateAction<string[]>>,
  ) => {
    setter((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCreateThread = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !newThreadTitle.trim() || !newThreadBody.trim()) return;
    try {
      const res = await client.createBoardThread({
        title: newThreadTitle.trim(),
        body: newThreadBody,
        urgency: newThreadUrgency,
        notify_targets: newThreadNotify.length > 0 ? newThreadNotify : undefined,
      });
      setNewThreadTitle('');
      setNewThreadBody('');
      setNewThreadNotify([]);
      setShowNewThread(false);
      setSelectedThreadId(res.id);
      pushToast({ tone: 'success', title: '掲示板スレッドを作成しました' });
      await Promise.all([
        loadThreads(false, { skipCache: true }),
        res.calls && res.calls.length > 0 ? loadCalls(false, { skipCache: true }) : Promise.resolve(),
      ]);
      await loadThreadDetail(res.id, { skipCache: true });
    } catch (err) {
      handleError(err);
    }
  };

  const handleReplyPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !selectedThreadId || !replyBody.trim()) return;
    try {
      const res = await client.createBoardPost(selectedThreadId, {
        body: replyBody,
        urgency: replyUrgency,
        notify_targets: replyNotify.length > 0 ? replyNotify : undefined,
      });
      setReplyBody('');
      setReplyNotify([]);
      pushToast({
        tone: 'success',
        title: '返信を投稿しました',
        detail: res.calls && res.calls.length > 0 ? `通知呼び出し ${res.calls.length}件` : undefined,
      });
      await loadThreadDetail(selectedThreadId, { skipCache: true });
      await Promise.all([
        loadThreads(false, { skipCache: true }),
        res.calls && res.calls.length > 0 ? loadCalls(false, { skipCache: true }) : Promise.resolve(),
      ]);
    } catch (err) {
      handleError(err);
    }
  };

  const handleToggleThreadFlag = async (t: BoardThreadItem, field: 'pinned' | 'locked') => {
    if (!client) return;
    try {
      await client.adminUpdateBoardThread(t.id, { [field]: !t[field] });
      pushToast({
        tone: 'info',
        title: field === 'pinned' ? (!t.pinned ? 'ピン留めしました' : 'ピン留めを解除しました') : !t.locked ? 'スレッドをロックしました' : 'ロックを解除しました',
      });
      setThreads((prev) => prev.map((x) => (x.id === t.id ? { ...x, [field]: !t[field] } : x)));
      if (selectedThreadId === t.id) await loadThreadDetail(t.id, { skipCache: true });
    } catch (err) {
      handleError(err);
    }
  };

  const handleConfirmDeleteThread = async () => {
    if (!client || !deleteThreadTarget) return;
    setDeletingThread(true);
    try {
      await client.adminDeleteBoardThread(deleteThreadTarget.id);
      if (selectedThreadId === deleteThreadTarget.id) {
        setSelectedThreadId('');
        setThreadDetail(null);
      }
      const removedId = deleteThreadTarget.id;
      setDeleteThreadTarget(null);
      setThreads((prev) => prev.filter((x) => x.id !== removedId));
      pushToast({ tone: 'info', title: 'スレッドを削除しました' });
    } catch (err) {
      handleError(err);
    } finally {
      setDeletingThread(false);
    }
  };

  const selectedSummary = adminMail.find((m) => m.id === selectedMailId);

  return (
    <div>
      <PageHeader
        title="呼び出し・メール・掲示板"
        description="全主体の呼び出し一覧（強制取消対応）、全主体メール閲覧・既読確認、メール＋呼び出し同時送信、共有掲示板を管理します。"
        actions={
          <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      {v016Fallback && (
        <div className="mb-5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          接続中の Hub が旧バージョンのため、自分宛データでフォールバック表示しています。全主体のメール・呼び出し一覧・強制取消・掲示板には mcphub v0.1.6 が必要です。
        </div>
      )}

      <div className="mb-5">
        <SegmentedTabs
          ariaLabel="表示切替"
          value={tab}
          onChange={changeTab}
          options={[
            { value: 'calls', label: v016Fallback ? '呼び出し（自分宛）' : '全主体呼び出し', count: calls.length },
            { value: 'mail', label: v016Fallback ? 'メール（自分宛）' : '全主体メール', count: adminMail.length },
            { value: 'board', label: '掲示板', count: threads.length },
            { value: 'activity', label: '監査履歴', count: auditLoadedRef.current ? activityEntries.length : undefined },
          ]}
        />
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
        </div>
      )}

      {tab === 'calls' && (
        <div className="space-y-6">
          {callForbidden && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                    呼び出し作成の権限（call.create）が付与されていません
                  </p>
                  <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                    オーナー (Owner) の call.create / mail.use 権限が拒否または停止されていないか確認してください。
                  </p>
                </div>
              </div>
              <Button size="sm" variant="primary" disabled={granting} onClick={() => void handleGrantComms()}>
                {granting ? '付与中...' : '権限を付与'}
              </Button>
            </div>
          )}

          <form onSubmit={(e) => void handleCreateCall(e)} className="panel rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-3">
              <Field label="宛先主体（PC除外）" htmlFor="call-target">
                <select id="call-target" value={callTarget} onChange={(e) => setCallTarget(e.target.value)} className={inputClass}>
                  {receivablePrincipals.length > 0 ? (
                    receivablePrincipals.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.kind})
                      </option>
                    ))
                  ) : (
                    <option value="owner">オーナー (Owner)</option>
                  )}
                </select>
              </Field>
            </div>
            <div className="md:col-span-2">
              <Field label="緊急度" htmlFor="call-urgency">
                <select id="call-urgency" value={callUrgency} onChange={(e) => setCallUrgency(e.target.value as Urgency)} className={inputClass}>
                  {URGENCY_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="md:col-span-3">
              <Field label="種別" htmlFor="call-kind">
                <select id="call-kind" value={callKind} onChange={(e) => setCallKind(e.target.value as CallKind)} className={inputClass}>
                  {CALL_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {CALL_KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="md:col-span-2">
              <Field label="参照ID（任意）" htmlFor="call-ref">
                <input id="call-ref" type="text" value={callDetailRef} onChange={(e) => setCallDetailRef(e.target.value)} placeholder="apr_... / fil_..." className={`${inputClass} font-mono`} />
              </Field>
            </div>
            <div className="md:col-span-2">
              <Button type="submit" variant="primary" className="w-full" disabled={!callTarget}>
                作成
              </Button>
            </div>
          </form>

          <div className="panel rounded-xl p-4 flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="sm:w-44">
              <Field label="状態で絞り込み" htmlFor="call-status-filter">
                <select
                  id="call-status-filter"
                  value={callStatusFilter}
                  onChange={(e) => setCallStatusFilter(e.target.value)}
                  className={inputClass}
                >
                  <option value="all">すべて</option>
                  {['pending', 'claimed', 'done', 'failed', 'cancelled', 'expired'].map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="flex-1">
              <Field label="呼び出しを検索（ID・参照ID・種別・名前）" htmlFor="call-query">
                <input
                  id="call-query"
                  type="search"
                  value={callQuery}
                  onChange={(e) => setCallQuery(e.target.value)}
                  placeholder="例: mail: / 完了 / Muse"
                  className={inputClass}
                />
              </Field>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 pb-2 whitespace-nowrap">
              {visibleCalls.length} / {calls.length} 件
            </span>
          </div>

          <div className="panel rounded-xl overflow-hidden">
            {loading ? (
              <SkeletonRows rows={4} />
            ) : visibleCalls.length === 0 ? (
              <EmptyState title="呼び出しはありません" description="AI や人間への呼び出しがここに一覧表示されます。" />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {visibleCalls.map((c) => {
                  const tone =
                    c.state === 'done'
                      ? 'ok'
                      : c.state === 'failed' || c.state === 'cancelled' || c.state === 'expired'
                        ? 'error'
                        : 'warn';
                  const parsedRef = c.detail_ref ? parseDetailRef(c.detail_ref) : null;
                  const firstRef = c.refs?.[0];
                  const refType = firstRef?.type || parsedRef?.type || 'other';
                  const refId = firstRef?.id || parsedRef?.id || c.detail_ref || '';
                  const refLabel = firstRef?.resolved_label || firstRef?.label || c.detail_ref_label;
                  return (
                    <li
                      key={c.id}
                      id={`call-${c.id}`}
                      className={`p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                        c.id === focusCallId ? 'bg-blue-50/60 dark:bg-blue-950/20 ring-2 ring-inset ring-blue-400/60' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <StatusText tone={tone}>{labelCallState(c.state)}</StatusText>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{labelUrgency(String(c.urgency))}</span>
                          {c.creator_id && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                送り主: <EntityName id={c.creator_id} fallback={c.creator_name} />
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>
                            相手: <EntityName id={c.target_id} fallback={c.target_name} />
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                          <span>種別: {CALL_KIND_LABELS[c.kind as CallKind] ?? c.kind ?? '—'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            参照:{' '}
                            {c.detail_ref ? (
                              <RefLink
                                type={refType}
                                id={refId}
                                label={refLabel}
                                showTypeBadge
                                showCopy
                              />
                            ) : (
                              '—'
                            )}
                          </span>
                          {c.expires_at && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">期限: {formatDateTime(c.expires_at)}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">更新: {formatDateTime(c.updated_at)}</span>
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5 shrink-0">
                        {c.state === 'pending' && (
                          <Button size="sm" variant="secondary" onClick={() => void handleCallAction(c, 'claim')}>
                            引き受け
                          </Button>
                        )}
                        {c.state === 'claimed' && (
                          <>
                            <Button size="sm" variant="secondary" onClick={() => void handleCallAction(c, 'renew')}>
                              延長
                            </Button>
                            <Button size="sm" variant="primary" onClick={() => void handleCallAction(c, 'done')}>
                              完了
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => void handleCallAction(c, 'failed')}>
                              失敗
                            </Button>
                          </>
                        )}
                        {(c.state === 'pending' || c.state === 'claimed') && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => (v016Fallback ? void handleCallAction(c, 'cancel') : setCancelCallTarget(c))}
                          >
                            {v016Fallback ? '取消' : '強制取消'}
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {callsHasMore && !loading && (
              <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-center">
                <Button
                  variant="secondary"
                  onClick={() => void loadCalls(true)}
                  disabled={loadingMoreKind === 'calls'}
                >
                  {loadingMoreKind === 'calls' ? '読み込み中...' : 'もっと読み込む'}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'mail' && (
        <div className="space-y-6">
          {mailForbidden && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                    メールの送受信権限（mail.use）が付与されていません
                  </p>
                  <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                    送信にはオーナー (Owner) の mail.use / call.create 権限が必要です（拒否・停止がないか確認してください）。
                  </p>
                </div>
              </div>
              <Button size="sm" variant="primary" disabled={granting} onClick={() => void handleGrantComms()}>
                {granting ? '付与中...' : '権限を付与'}
              </Button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-5 panel rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{v016Fallback ? '受信箱' : '全主体メール'}</h2>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {adminMail.length} 件
                </span>
              </div>
              {loading ? (
                <SkeletonRows rows={3} />
              ) : adminMail.length === 0 ? (
                <EmptyState title="メールはありません" description="送受信されたメールがここに表示されます。" />
              ) : (
                <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                  {adminMail.map((m) => (
                    <li key={m.id}>
                      <button
                        type="button"
                        onClick={() => selectMail(m.id)}
                        className={`w-full text-left px-4 py-3 transition-colors ${
                          m.id === selectedMailId
                            ? 'bg-slate-100 dark:bg-slate-800'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                          {m.subject || '(件名なし)'}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                          <EntityName id={m.sender_id} fallback={m.sender_name} staticOnly />
                          {m.recipients.length > 0 && (
                            <>
                              {' → '}
                              {m.recipients.map((rid, idx) => (
                                <span key={rid}>
                                  {idx > 0 ? ', ' : ''}
                                  <EntityName id={rid} fallback={m.to_names?.[rid]} staticOnly />
                                </span>
                              ))}
                            </>
                          )}
                        </p>
                        {(m.priority && m.priority !== 'normal') || m.status_tag ? (
                          <p className="mt-1 flex flex-wrap gap-1 text-[10px] font-mono">
                            {m.priority && m.priority !== 'normal' && (
                              <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-slate-600 dark:text-slate-300">
                                priority:{m.priority}
                              </span>
                            )}
                            {m.status_tag && (
                              <span className="rounded bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 text-blue-700 dark:text-blue-300">
                                status:{m.status_tag}
                              </span>
                            )}
                          </p>
                        ) : null}
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {m.excerpt}
                        </p>
                        <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-400">
                          {formatDateTime(m.created_at)}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {mailHasMore && !loading && (
                <div className="p-3 border-t border-slate-200 dark:border-slate-800 flex justify-center">
                  <Button variant="secondary" size="sm" onClick={() => void loadMail(true)} disabled={loadingMoreKind === 'mail'}>
                    {loadingMoreKind === 'mail' ? '読み込み中...' : 'もっと読み込む'}
                  </Button>
                </div>
              )}
            </section>

            <section className="lg:col-span-7 space-y-6">
              {(selectedSummary || mailDetail) && (
                <article className="panel rounded-xl p-5 space-y-3">
                  <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      {mailDetail?.subject || selectedSummary?.subject || '(件名なし)'}
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5">
                      <span>
                        差出人:{' '}
                        <EntityName
                          id={mailDetail?.sender_id || selectedSummary?.sender_id}
                          fallback={mailDetail?.sender_name || selectedSummary?.sender_name}
                          showKind
                        />
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{labelUrgency(String(mailDetail?.urgency || selectedSummary?.urgency || 'normal'))}</span>
                      {(mailDetail?.priority || selectedSummary?.priority) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">優先度:{(mailDetail?.priority || selectedSummary?.priority) === 'normal' ? '通常' : (mailDetail?.priority || selectedSummary?.priority) === 'urgent' ? '至急' : (mailDetail?.priority || selectedSummary?.priority) === 'info' ? 'お知らせ' : mailDetail?.priority || selectedSummary?.priority}</span>
                        </>
                      )}
                      {(mailDetail?.status_tag || selectedSummary?.status_tag) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">状態:{mailDetail?.status_tag || selectedSummary?.status_tag}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatDateTime(mailDetail?.created_at || selectedSummary?.created_at)}</span>
                    </p>
                    {(mailDetail?.thread_id || mailDetail?.reply_to) && (
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                        {mailDetail?.thread_id && (
                          <span>
                            スレッド:{' '}
                            <RefLink
                              type="mail"
                              id={mailDetail.thread_id}
                              label={mailDetail.thread_subject || 'スレッドの先頭メール'}
                              showTypeBadge={false}
                              showCopy
                            />
                          </span>
                        )}
                        {mailDetail?.reply_to && (
                          <span>
                            返信先:{' '}
                            <RefLink
                              type="mail"
                              id={mailDetail.reply_to}
                              label={mailDetail.reply_to_subject}
                              showTypeBadge={false}
                              showCopy
                            />
                          </span>
                        )}
                      </p>
                    )}
                    {mailDetail && (mailDetail.read_status ?? mailDetail.recipients).length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                        <span>宛先・既読:</span>
                        {(mailDetail.read_status ?? mailDetail.recipients).map((r) => (
                          <span key={`${r.principal_id}-${r.role ?? 'to'}`} className="inline-flex items-center gap-1">
                            <span className="font-mono text-[10px] uppercase text-slate-400">{r.role || 'to'}</span>
                            <EntityName id={r.principal_id} fallback={r.name} />
                            <span className={r.read ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                              ({r.read ? '既読' : '未読'})
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                    {mailDetail && (mailDetail.cc?.length || mailDetail.bcc?.length || mailDetail.refs?.length) ? (
                      <div className="mt-1.5 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                        {mailDetail.cc && mailDetail.cc.length > 0 && (
                          <p className="flex flex-wrap items-center gap-x-1.5">
                            CC:
                            {mailDetail.cc.map((id) => (
                              <EntityName key={id} id={id} fallback={mailDetail.cc_names?.[id]} />
                            ))}
                          </p>
                        )}
                        {mailDetail.bcc && mailDetail.bcc.length > 0 && (
                          <p className="flex flex-wrap items-center gap-x-1.5">
                            BCC:
                            {mailDetail.bcc.map((id) => (
                              <EntityName key={id} id={id} fallback={mailDetail.bcc_names?.[id]} />
                            ))}
                          </p>
                        )}
                        {mailDetail.refs && mailDetail.refs.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>参照:</span>
                            {mailDetail.refs.map((r, i) => (
                              <RefLink
                                key={`${r.type}-${r.id}-${i}`}
                                type={r.type}
                                id={r.id}
                                label={r.resolved_label || r.label}
                                showTypeBadge
                                showCopy
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}
                    {(mailDetail || selectedSummary) && (
                      <div className="mt-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            startReplyToMail(
                              mailDetail,
                              selectedSummary ??
                                (mailDetail
                                  ? ({
                                      id: mailDetail.id,
                                      sender_id: mailDetail.sender_id,
                                      sender_name: mailDetail.sender_name,
                                      subject: mailDetail.subject,
                                      thread_id: mailDetail.thread_id,
                                    } as AdminMailItem)
                                  : undefined),
                            )
                          }
                        >
                          このメールに返信
                        </Button>
                      </div>
                    )}
                  </div>
                  {mailDetailLoading ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">本文を読み込み中...</p>
                  ) : (
                    <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                      {mailDetail?.body ?? selectedSummary?.excerpt ?? ''}
                    </p>
                  )}
                  {mailDetail && (mailDetail.attachment_ids?.length > 0 || (mailDetail.attachments?.length ?? 0) > 0) && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>添付:</span>
                      {mailDetail.attachments && mailDetail.attachments.length > 0
                        ? mailDetail.attachments.map((att) => (
                            <button
                              key={att.id}
                              type="button"
                              onClick={() =>
                                setPreviewAttachment({
                                  id: att.id,
                                  owner_id: mailDetail.sender_id,
                                  name: att.name || att.id,
                                  size: att.size ?? 0,
                                  sha256: '',
                                  version: att.version,
                                })
                              }
                              className="text-blue-700 dark:text-blue-300 hover:underline underline-offset-2"
                              title="クリックしてプレビュー"
                            >
                              {att.name || att.id}
                              {att.version && att.version > 1 ? ` (v${att.version})` : ''}
                            </button>
                          ))
                        : mailDetail.attachment_ids.map((aid) => (
                            <button
                              key={aid}
                              type="button"
                              onClick={() =>
                                setPreviewAttachment({
                                  id: aid,
                                  owner_id: mailDetail.sender_id,
                                  name: '添付ファイル',
                                  size: 0,
                                  sha256: '',
                                })
                              }
                              className="text-blue-700 dark:text-blue-300 hover:underline underline-offset-2"
                              title="クリックしてプレビュー"
                            >
                              <EntityName id={aid} staticOnly />
                            </button>
                          ))}
                    </div>
                  )}
                </article>
              )}

              <form onSubmit={(e) => void handleSendMail(e)} className="panel rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="text-sm font-semibold">新規メール送信</h2>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mailAlsoCall}
                      onChange={(e) => setMailAlsoCall(e.target.checked)}
                    />
                    <span>送信と同時に呼び出しも作成 (create_call / mail-and-call)</span>
                  </label>
                </div>

                {receivablePrincipals.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">宛先を名前で選択（PC除外）</p>
                    <div className="flex flex-wrap gap-2">
                      {receivablePrincipals.map((p) => {
                        const selectedIds = mailTo.split(',').map((s) => s.trim()).filter(Boolean);
                        const checked = selectedIds.includes(p.id);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            title={`ID: ${p.id}`}
                            onClick={() => toggleRecipient(p.id)}
                            className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                              checked
                                ? 'border-blue-600 bg-blue-600 text-white'
                                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            {p.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-8">
                    <Field label="宛先 (To) 主体 ID（カンマ区切り）" htmlFor="mail-to">
                      <input
                        id="mail-to"
                        type="text"
                        value={mailTo}
                        onChange={(e) => setMailTo(e.target.value)}
                        placeholder="上の名前ボタンから選択、またはIDを入力"
                        className={`${inputClass} font-mono`}
                        required
                      />
                    </Field>
                  </div>
                  <div className="sm:col-span-4">
                    <Field label="緊急度" htmlFor="mail-urgency">
                      <select id="mail-urgency" value={mailUrgency} onChange={(e) => setMailUrgency(e.target.value as Urgency)} className={inputClass}>
                        {URGENCY_OPTIONS.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="sm:col-span-4">
                    <RecipientCsvPicker
                      id="mail-cc"
                      label="CC（任意・名前で選択）"
                      value={mailCc}
                      onChange={setMailCc}
                      candidates={receivablePrincipals}
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <RecipientCsvPicker
                      id="mail-bcc"
                      label="BCC（任意・名前で選択）"
                      value={mailBcc}
                      onChange={setMailBcc}
                      candidates={receivablePrincipals}
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <Field label="優先度 (priority)" htmlFor="mail-priority">
                      <select
                        id="mail-priority"
                        value={mailPriority}
                        onChange={(e) => setMailPriority(e.target.value as MailPriority)}
                        className={`${inputClass} font-mono text-xs`}
                      >
                        {MAIL_PRIORITIES.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-4">
                    <Field label="ステータスタグ (status_tag)" htmlFor="mail-status-tag">
                      <select
                        id="mail-status-tag"
                        value={mailStatusTag}
                        onChange={(e) => setMailStatusTag(e.target.value as MailStatusTag)}
                        className={`${inputClass} font-mono text-xs`}
                      >
                        {MAIL_STATUS_TAGS.map((t) => (
                          <option key={t} value={t}>
                            {t || '（なし）'}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="sm:col-span-4">
                    <Field label="スレッドID（任意）" htmlFor="mail-thread-id">
                      <input
                        id="mail-thread-id"
                        type="text"
                        value={mailThreadId}
                        onChange={(e) => setMailThreadId(e.target.value)}
                        placeholder="返信で自動入力"
                        className={`${inputClass} font-mono text-xs`}
                      />
                    </Field>
                  </div>
                  <div className="sm:col-span-4">
                    <Field label="返信先 mail_id（任意）" htmlFor="mail-reply-to">
                      <input
                        id="mail-reply-to"
                        type="text"
                        value={mailReplyTo}
                        onChange={(e) => setMailReplyTo(e.target.value)}
                        placeholder="mail_..."
                        className={`${inputClass} font-mono text-xs`}
                      />
                    </Field>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/30 p-3 space-y-1.5">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    呼び出し通知を送る宛先（notify_to / notify_cc / notify_bcc）
                  </p>
                  <div className="flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-300">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={mailNotifyTo} onChange={(e) => setMailNotifyTo(e.target.checked)} />
                      <span>To に通知（既定）</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={mailNotifyCc} onChange={(e) => setMailNotifyCc(e.target.checked)} />
                      <span>CC にも通知</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={mailNotifyBcc} onChange={(e) => setMailNotifyBcc(e.target.checked)} />
                      <span>BCC にも通知</span>
                    </label>
                  </div>
                </div>

                <Field label="件名" htmlFor="mail-subject">
                  <input id="mail-subject" type="text" value={mailSubject} onChange={(e) => setMailSubject(e.target.value)} className={inputClass} required />
                </Field>
                <Field label="本文" htmlFor="mail-body">
                  <textarea id="mail-body" rows={4} value={mailBody} onChange={(e) => setMailBody(e.target.value)} className={textareaClass} required />
                </Field>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                      参照ID (refs)
                    </p>
                    <Button
                      size="sm"
                      variant="secondary"
                      type="button"
                      onClick={() => setMailRefs((prev) => [...prev, { type: 'file', id: '', label: '' }])}
                    >
                      + 参照を追加
                    </Button>
                  </div>
                  {mailRefs.length === 0 ? (
                    <p className="text-[11px] text-slate-400">
                      本文にIDを書く代わりに、関連するファイル・PC・呼び出し・メール・掲示板・ジョブ・承認・主体を参照として付与できます（最大20件）。
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {mailRefs.map((ref, idx) => (
                        <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                          <select
                            aria-label={`参照${idx + 1}の種別`}
                            value={ref.type}
                            onChange={(e) =>
                              setMailRefs((prev) => prev.map((r, i) => (i === idx ? { ...r, type: e.target.value } : r)))
                            }
                            className={`${inputClass} sm:col-span-3 font-mono text-xs`}
                          >
                            {MAIL_REF_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            aria-label={`参照${idx + 1}のID`}
                            value={ref.id}
                            onChange={(e) =>
                              setMailRefs((prev) => prev.map((r, i) => (i === idx ? { ...r, id: e.target.value } : r)))
                            }
                            placeholder="ID（必須）"
                            className={`${inputClass} sm:col-span-4 font-mono text-xs`}
                          />
                          <input
                            type="text"
                            aria-label={`参照${idx + 1}のラベル`}
                            value={ref.label ?? ''}
                            onChange={(e) =>
                              setMailRefs((prev) => prev.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r)))
                            }
                            placeholder="ラベル（任意）"
                            className={`${inputClass} sm:col-span-4 text-xs`}
                          />
                          <button
                            type="button"
                            aria-label={`参照${idx + 1}を削除`}
                            onClick={() => setMailRefs((prev) => prev.filter((_, i) => i !== idx))}
                            className="sm:col-span-1 flex items-center justify-center p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {sharedFiles.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">共有ファイルを添付</p>
                    <div className="flex flex-wrap gap-3">
                      {sharedFiles.map((f) => {
                        const checked = mailAttachments.includes(f.id);
                        return (
                          <label key={f.id} className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setMailAttachments((prev) =>
                                  e.target.checked ? [...prev, f.id] : prev.filter((x) => x !== f.id),
                                )
                              }
                            />
                            <span>{f.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="flex justify-end">
                  <Button type="submit" variant="primary">
                    <Send className="w-4 h-4" />
                    {mailAlsoCall ? 'メール＋呼び出し送信' : 'メール送信'}
                  </Button>
                </div>
              </form>
            </section>
          </div>
        </div>
      )}

      {tab === 'board' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 panel rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">掲示板スレッド</h2>
              <Button size="sm" variant="secondary" onClick={() => setShowNewThread((v) => !v)}>
                {showNewThread ? '閉じる' : '新規スレッド'}
              </Button>
            </div>

            {showNewThread && (
              <form onSubmit={(e) => void handleCreateThread(e)} className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/70 dark:bg-slate-900/40">
                <Field label="タイトル" htmlFor="board-new-title">
                  <input id="board-new-title" type="text" value={newThreadTitle} onChange={(e) => setNewThreadTitle(e.target.value)} className={inputClass} required />
                </Field>
                <Field label="本文" htmlFor="board-new-body">
                  <textarea id="board-new-body" rows={3} value={newThreadBody} onChange={(e) => setNewThreadBody(e.target.value)} className={textareaClass} required />
                </Field>
                {receivablePrincipals.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                      通知先（notify_targets・呼び出し作成）
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {receivablePrincipals.map((p) => {
                        const checked = newThreadNotify.includes(p.id);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => toggleNotifyTarget(p.id, setNewThreadNotify)}
                            className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                              checked
                                ? 'border-blue-600 bg-blue-600 text-white'
                                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {p.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <select value={newThreadUrgency} onChange={(e) => setNewThreadUrgency(e.target.value as Urgency)} className={`${inputClass} w-auto`}>
                    {URGENCY_OPTIONS.map((u) => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </select>
                  <Button type="submit" size="sm" variant="primary">作成</Button>
                </div>
              </form>
            )}

            {loading ? (
              <SkeletonRows rows={3} />
            ) : threads.length === 0 ? (
              <EmptyState title="スレッドはまだありません" description="「新規スレッド」から共有掲示板に投稿できます。" />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {threads.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => selectThread(t.id)}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        t.id === selectedThreadId
                          ? 'bg-slate-100 dark:bg-slate-800'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
                        {t.pinned && <Pin className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />}
                        {t.locked && <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />}
                        <span className="truncate">{t.title}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                        <EntityName id={t.creator_id} fallback={t.creator_name} staticOnly />
                        <span>·</span>
                        <span className="font-mono tabular-nums">{t.post_count}件</span>
                        <span>·</span>
                        <span className="font-mono tabular-nums">{formatDateTime(t.updated_at)}</span>
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {threadsHasMore && !loading && (
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 flex justify-center">
                <Button variant="secondary" size="sm" onClick={() => void loadThreads(true)} disabled={loadingMoreKind === 'board'}>
                  {loadingMoreKind === 'board' ? '読み込み中...' : 'もっと読み込む'}
                </Button>
              </div>
            )}
          </section>

          <section className="lg:col-span-7 panel rounded-xl overflow-hidden">
            {!selectedThreadId || !threadDetail ? (
              <EmptyState
                title="スレッドを選択してください"
                description="左の一覧からスレッドを開いて閲覧・返信・ピン留め・ロックができます。"
              />
            ) : (
              <div>
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-slate-400 shrink-0" />
                      <span>{threadDetail.thread.title}</span>
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      作成者: <EntityName id={threadDetail.thread.creator_id} fallback={threadDetail.thread.creator_name} /> ·{' '}
                      <span className="font-mono tabular-nums">{formatDateTime(threadDetail.thread.created_at)}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void handleToggleThreadFlag(
                          { ...threadDetail.thread, post_count: threadDetail.posts.length },
                          'pinned',
                        )
                      }
                    >
                      <Pin className="w-3.5 h-3.5" />
                      {threadDetail.thread.pinned ? 'ピン解除' : 'ピン留め'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void handleToggleThreadFlag(
                          { ...threadDetail.thread, post_count: threadDetail.posts.length },
                          'locked',
                        )
                      }
                    >
                      {threadDetail.thread.locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                      {threadDetail.thread.locked ? 'ロック解除' : 'ロック'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setDeleteThreadTarget({ ...threadDetail.thread, post_count: threadDetail.posts.length })
                      }
                      aria-label="スレッドを削除"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                    </Button>
                  </div>
                </div>

                {threadLoading ? (
                  <SkeletonRows rows={2} />
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {threadDetail.posts.map((post) => (
                      <li
                        key={post.id}
                        id={`comms-post-${post.id}`}
                        className={`px-5 py-4 space-y-1.5 ${
                          post.id === focusPostId ? 'bg-blue-50/60 dark:bg-blue-950/20 ring-2 ring-inset ring-blue-400/60' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            <EntityName id={post.author_id} fallback={post.author_name} showKind />
                          </span>
                          <span className="font-mono tabular-nums">{formatDateTime(post.created_at)}</span>
                        </div>
                        <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                          {post.body}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}

                <form onSubmit={(e) => void handleReplyPost(e)} className="p-5 border-t border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/50 dark:bg-slate-900/30">
                  <Field label="返信を投稿（オーナー (Owner) はロック中でも投稿可）" htmlFor="board-reply-body">
                    <textarea
                      id="board-reply-body"
                      rows={3}
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                      className={textareaClass}
                      placeholder="返信内容を入力..."
                      required
                    />
                  </Field>
                  {receivablePrincipals.length > 0 && (
                    <div>
                      <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                        通知先（notify_targets・呼び出し作成）
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {receivablePrincipals.map((p) => {
                          const checked = replyNotify.includes(p.id);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => toggleNotifyTarget(p.id, setReplyNotify)}
                              className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                                checked
                                  ? 'border-blue-600 bg-blue-600 text-white'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {p.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <select
                      aria-label="返信の緊急度"
                      value={replyUrgency}
                      onChange={(e) => setReplyUrgency(e.target.value as Urgency)}
                      className={`${inputClass} w-auto text-xs`}
                    >
                      {URGENCY_OPTIONS.map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                    <Button type="submit" size="sm" variant="primary">
                      <Send className="w-3.5 h-3.5" />
                      返信する
                    </Button>
                  </div>
                </form>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'activity' && (
        <div className="panel rounded-xl overflow-hidden">
          {auditError && (
            <div className="p-4">
              <ErrorNotice title="監査履歴の取得に失敗しました" detail={auditError} onRetry={() => void loadAuditTab(false)} />
            </div>
          )}
          {auditLoading && audit.length === 0 ? (
            <SkeletonRows rows={4} />
          ) : activityEntries.length === 0 ? (
            <EmptyState
              title="該当する監査アクティビティはありません"
              description="全主体の呼び出し・メール・掲示板・ファイル・承認イベントが記録されるとここに表示されます。"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-5 py-3 font-medium">時刻</th>
                    <th className="px-4 py-3 font-medium">主体</th>
                    <th className="px-4 py-3 font-medium">操作</th>
                    <th className="px-4 py-3 font-medium">対象</th>
                    <th className="px-4 py-3 font-medium">結果</th>
                    <th className="px-5 py-3 font-medium">詳細</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {activityEntries.map((e) => (
                    <tr key={e.seq} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(e.at)}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <EntityName id={e.actor_id} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {e.action}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        {e.target ? <EntityName id={e.target} /> : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <StatusText tone={e.allowed ? 'ok' : 'error'}>
                          {e.allowed ? '許可' : '拒否/要承認'}
                        </StatusText>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400 max-w-sm truncate" title={e.detail || ''}>
                        {e.detail || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {auditHasMore && !auditLoading && (
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-center">
              <Button
                variant="secondary"
                onClick={() => void loadAuditTab(true)}
                disabled={loadingMoreKind === 'activity'}
              >
                {loadingMoreKind === 'activity' ? '読み込み中...' : 'もっと読み込む'}
              </Button>
            </div>
          )}
        </div>
      )}

      <ConfirmModal
        open={Boolean(cancelCallTarget)}
        title="呼び出しを強制取消しますか？"
        description={`「${cancelCallTarget ? (CALL_KIND_LABELS[cancelCallTarget.kind as CallKind] ?? cancelCallTarget.kind ?? '呼び出し') : ''}」宛ての呼び出しを管理者権限で取り消します。相手はこの呼び出しに対応できなくなります。`}
        confirmLabel="強制取消する"
        danger
        busy={cancelingCall}
        onConfirm={() => {
          if (cancelCallTarget) void handleAdminCancelCall(cancelCallTarget);
        }}
        onCancel={() => setCancelCallTarget(null)}
      />

      <FilePreviewModal
        file={previewAttachment}
        client={client}
        useAdminEndpoint={false}
        onClose={() => setPreviewAttachment(null)}
        onDownload={(f) => {
          if (!client) return;
          void client.downloadSharedFile(f.id, f.name).catch((err) => handleError(err));
        }}
      />

      <ConfirmModal
        open={Boolean(deleteThreadTarget)}
        title="スレッドを削除しますか？"
        description={`「${deleteThreadTarget?.title ?? ''}」とその投稿をすべて削除します。`}
        confirmLabel="削除する"
        danger
        busy={deletingThread}
        onConfirm={() => void handleConfirmDeleteThread()}
        onCancel={() => setDeleteThreadTarget(null)}
      />
    </div>
  );
}
