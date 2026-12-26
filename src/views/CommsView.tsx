import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Send, ShieldAlert } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { HubApiError } from '../lib/api';
import { buildCreateCallPayload, formatDateTime } from '../lib/rules';
import {
  CALL_KIND_LABELS,
  CALL_KINDS,
  URGENCY_OPTIONS,
  type CallItem,
  type CallKind,
  type MailItem,
  type Principal,
  type SharedFileItem,
  type Urgency,
} from '../types/mcphub';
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

export function CommsView() {
  const { client, grantOwnerPermissions, refreshDirectory, pushToast, handleError } = useHub();
  const [tab, setTab] = useState<'calls' | 'mail'>('calls');
  const [calls, setCalls] = useState<CallItem[]>([]);
  const [mail, setMail] = useState<MailItem[]>([]);
  const [principals, setPrincipals] = useState<Principal[]>([]);
  const [sharedFiles, setSharedFiles] = useState<SharedFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mailForbidden, setMailForbidden] = useState(false);
  const [callForbidden, setCallForbidden] = useState(false);
  const [granting, setGranting] = useState(false);

  // Hub's GET /api/v1/calls omits claim_id; cache it in memory after claim succeeds
  const [claimIds, setClaimIds] = useState<Record<string, string>>({});

  // Create call form (v0.1.5 requires kind in CALL_KINDS; 'notice' causes 400 bad_args)
  const [callTarget, setCallTarget] = useState('');
  const [callUrgency, setCallUrgency] = useState<Urgency>('normal');
  const [callKind, setCallKind] = useState<CallKind>('task');
  const [callDetailRef, setCallDetailRef] = useState('');

  // Send mail form
  const [selectedMailId, setSelectedMailId] = useState('');
  const [mailTo, setMailTo] = useState('');
  const [mailSubject, setMailSubject] = useState('');
  const [mailBody, setMailBody] = useState('');
  const [mailUrgency, setMailUrgency] = useState<Urgency>('normal');
  const [mailAttachments, setMailAttachments] = useState<string[]>([]);

  // Hub internal/hub/calls.go canReceive() rejects device and disabled principals with 404
  const receivablePrincipals = useMemo(
    () => principals.filter((p) => p.kind !== 'device' && !p.disabled),
    [principals],
  );

  const load = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    setMailForbidden(false);
    try {
      const [cl, ml, pr, sf] = await Promise.all([
        client.listCalls(0),
        client.listMail(0).catch((err) => {
          if (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')) {
            setMailForbidden(true);
            return { items: [] as MailItem[], next_after: 0 };
          }
          throw err;
        }),
        client.listPrincipals().catch(() => [] as Principal[]),
        client.listSharedFiles(0).catch(() => ({ items: [] as SharedFileItem[], next_after: 0 })),
      ]);
      setCalls(cl.items);
      setMail(ml.items);
      setPrincipals(pr);
      setSharedFiles(sf.items);
      void refreshDirectory();
      if (ml.items.length > 0 && !selectedMailId) setSelectedMailId(ml.items[0].id);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : '呼び出し・メールの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  const handleGrantComms = async () => {
    setGranting(true);
    try {
      const ok = await grantOwnerPermissions(['call.create', 'mail.use']);
      if (ok) {
        setCallForbidden(false);
        await load();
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
    const exists = current.includes(id);
    const next = exists ? current.filter((x) => x !== id) : [...current, id];
    setMailTo(next.join(', '));
  };

  useEffect(() => {
    void load();
  }, [client]);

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
      await client.createCall(built.payload);
      setCallDetailRef('');
      setCallForbidden(false);
      pushToast({ tone: 'success', title: '呼び出しを作成しました' });
      await load();
    } catch (err) {
      if (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')) {
        setCallForbidden(true);
      }
      handleError(err);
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
      pushToast({ tone: 'info', title: `呼び出しを更新しました (${action})` });
      await load();
    } catch (err) {
      handleError(err);
    }
  };

  const handleSendMail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !mailTo.trim() || !mailSubject.trim()) return;
    try {
      const recipients = mailTo
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await client.sendMail({
        to: recipients,
        subject: mailSubject.trim(),
        body: mailBody,
        urgency: mailUrgency,
        attachment_ids: mailAttachments.length > 0 ? mailAttachments : undefined,
      });
      setMailSubject('');
      setMailBody('');
      setMailAttachments([]);
      pushToast({ tone: 'success', title: 'メールを送信しました' });
      await load();
    } catch (err) {
      handleError(err);
    }
  };

  const selectedMail = mail.find((m) => m.id === selectedMailId);

  return (
    <div>
      <PageHeader
        title="呼び出し・メール"
        description="AI・人間間の呼び出し状態管理と、添付ファイル付きメールの閲覧・送信を行います。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      <div className="mb-5">
        <SegmentedTabs
          ariaLabel="表示切替"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'calls', label: '呼び出し', count: calls.length },
            { value: 'mail', label: 'メール', count: mail.length },
          ]}
        />
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load()} />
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
                    mcphub v0.1.5 ではオーナー（admin）にも call.create / mail.use の初期権限がありません。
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
                    <option value="owner">オーナー (owner)</option>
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

          <div className="panel rounded-xl overflow-hidden">
            {loading ? (
              <SkeletonRows rows={4} />
            ) : calls.length === 0 ? (
              <EmptyState title="呼び出しはありません" description="自分宛の呼び出しがここに表示されます。AI や持ち主宛の呼び出しを上から作成できます。" />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {calls.map((c) => {
                  const tone =
                    c.state === 'done'
                      ? 'ok'
                      : c.state === 'failed' || c.state === 'cancelled' || c.state === 'expired'
                        ? 'error'
                        : 'warn';
                  return (
                    <li key={c.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <StatusText tone={tone}>{c.state}</StatusText>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{c.urgency}</span>
                          {c.creator_id && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                送り主: <EntityName id={c.creator_id} />
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>
                            相手: <EntityName id={c.target_id} />
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span>種別: {c.kind || '—'}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            参照: {c.detail_ref ? <EntityName id={c.detail_ref} /> : '—'}
                          </span>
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
                          <Button size="sm" variant="ghost" onClick={() => void handleCallAction(c, 'cancel')}>
                            取消
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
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
                    mcphub v0.1.5 ではオーナー（admin）にも mail.use / call.create の初期権限がありません。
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
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">受信箱</h2>
            </div>
            {loading ? (
              <SkeletonRows rows={3} />
            ) : mail.length === 0 ? (
              <EmptyState title="メールはありません" description="受信したメールがここに表示されます。" />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {mail.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedMailId(m.id)}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        m.id === selectedMailId
                          ? 'bg-slate-100 dark:bg-slate-800'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">{m.subject}</p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <EntityName id={m.sender_id} staticOnly /> ·{' '}
                        <span className="font-mono tabular-nums">{formatDateTime(m.created_at)}</span>
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="lg:col-span-7 space-y-6">
            {selectedMail && (
              <article className="panel rounded-xl p-5 space-y-3">
                <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{selectedMail.subject}</h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    差出人: <EntityName id={selectedMail.sender_id} showKind /> ·{' '}
                    <span className="font-mono tabular-nums">{formatDateTime(selectedMail.created_at)}</span>
                  </p>
                </div>
                <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                  {selectedMail.body}
                </p>
                {selectedMail.attachment_ids && selectedMail.attachment_ids.length > 0 && (
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>添付:</span>
                    {selectedMail.attachment_ids.map((aid, idx) => (
                      <span key={aid}>
                        {idx > 0 ? '、' : ''}
                        <EntityName id={aid} />
                      </span>
                    ))}
                  </div>
                )}
              </article>
            )}

            <form onSubmit={(e) => void handleSendMail(e)} className="panel rounded-xl p-5 space-y-4">
              <h2 className="text-sm font-semibold">新規メール送信</h2>
              {principals.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">宛先を名前で選択</p>
                  <div className="flex flex-wrap gap-2">
                    {principals.map((p) => {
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
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <Field label="宛先主体 ID（カンマ区切り）" htmlFor="mail-to">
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
              <Field label="件名" htmlFor="mail-subject">
                <input id="mail-subject" type="text" value={mailSubject} onChange={(e) => setMailSubject(e.target.value)} className={inputClass} required />
              </Field>
              <Field label="本文" htmlFor="mail-body">
                <textarea id="mail-body" rows={4} value={mailBody} onChange={(e) => setMailBody(e.target.value)} className={textareaClass} required />
              </Field>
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
                  送信
                </Button>
              </div>
            </form>
          </section>
          </div>
        </div>
      )}
    </div>
  );
}
