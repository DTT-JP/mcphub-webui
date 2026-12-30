import { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  CheckSquare,
  Eye,
  FileText,
  FolderOpen,
  KeyRound,
  Lock,
  Mail,
  Menu,
  MessageSquare,
  Monitor,
  Moon,
  OctagonAlert,
  Settings,
  Shield,
  Smartphone,
  Sun,
  X,
} from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDurationSec } from '../lib/rules';
import { formatVersionLabel, getWebuiVersion, isVersionMismatch } from '../lib/version';

interface NavItem {
  path: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group: string;
  badge?: number;
  badgeTone?: 'warn' | 'error';
  /** Primary destinations shown in the mobile bottom tab bar (#16). */
  mobilePrimary?: boolean;
  mobileLabel?: string;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    route,
    navigate,
    theme,
    resolvedDark,
    setTheme,
    activeProfile,
    isSandbox,
    idleLockLeftSec,
    maxAuthLeftSec,
    pendingApprovalsCount,
    activeStopsCount,
    badges,
    hubMeta,
    sseStatus,
    lockScreen,
    lockSession,
    triggerReauthModal,
  } = useHub();

  const [mobileOpen, setMobileOpen] = useState(false);
  const nextLockLeftSec = Math.min(idleLockLeftSec, maxAuthLeftSec);
  const webuiVersion = getWebuiVersion();
  const hubVersion = hubMeta?.version;
  const versionMismatch = isVersionMismatch(hubVersion, webuiVersion);

  // Close the drawer on Escape
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  // Lock background scroll only while the mobile drawer is open, and always restore on close/unmount.
  useEffect(() => {
    if (!mobileOpen) return;
    const root = document.documentElement;
    const prevOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = prevOverflow;
    };
  }, [mobileOpen]);

  const pendingClientAuthCount = (badges?.pending_pairings ?? 0) + (badges?.pending_oauth ?? 0);
  const navItems: NavItem[] = [
    { path: '/', label: '概要', icon: Activity, group: '運用', mobilePrimary: true },
    {
      path: '/activity',
      label: '見守りタイムライン',
      icon: Eye,
      group: '運用',
      badge: badges && badges.flagged_activity > 0 ? badges.flagged_activity : undefined,
      badgeTone: 'error',
    },
    {
      path: '/approvals',
      label: '承認待ち',
      icon: CheckSquare,
      group: '運用',
      badge: pendingApprovalsCount > 0 ? pendingApprovalsCount : undefined,
      badgeTone: 'warn',
      mobilePrimary: true,
      mobileLabel: '承認',
    },
    {
      path: '/stops',
      label: '緊急停止',
      icon: OctagonAlert,
      group: '運用',
      badge: activeStopsCount > 0 ? activeStopsCount : undefined,
      badgeTone: 'error',
    },
    {
      path: '/devices',
      label: 'PC・画面操作',
      icon: Monitor,
      group: 'リソース',
      mobilePrimary: true,
      mobileLabel: 'PC',
    },
    { path: '/files', label: '共有ファイル', icon: FolderOpen, group: 'リソース' },
    {
      path: '/comms',
      label: 'メール',
      icon: Mail,
      group: 'リソース',
      badge: badges && (badges.unread_mail_owner ?? 0) > 0 ? badges.unread_mail_owner : undefined,
      badgeTone: 'warn',
      mobilePrimary: true,
      mobileLabel: 'メール',
    },
    {
      path: '/board',
      label: '掲示板',
      icon: MessageSquare,
      group: 'リソース',
      badge: badges && (badges.unread_threads ?? 0) > 0 ? badges.unread_threads : undefined,
      badgeTone: 'warn',
    },
    { path: '/ai', label: 'AI タスク', icon: Bot, group: 'リソース' },
    { path: '/briefing', label: 'ブリーフィング・ガイド', icon: BookOpen, group: 'リソース' },
    { path: '/principals', label: '主体・権限', icon: Shield, group: '管理' },
    {
      path: '/clients',
      label: 'クライアント管理',
      icon: Smartphone,
      group: '管理',
      badge: pendingClientAuthCount > 0 ? pendingClientAuthCount : undefined,
      badgeTone: 'warn',
    },
    { path: '/settings', label: '設定値', icon: Settings, group: '管理' },
    { path: '/audit', label: '監査ログ', icon: FileText, group: '管理', mobilePrimary: true, mobileLabel: '監査' },
    { path: '/keys', label: '鍵・接続設定', icon: KeyRound, group: 'ローカル' },
  ];

  const groups = ['運用', 'リソース', '管理', 'ローカル'];
  const mobilePrimaryItems = navItems.filter((n) => n.mobilePrimary);
  const currentItem =
    navItems.find((n) => n.path === route.path) ??
    (route.path === '/oauth' ? { label: 'OAuth 許可' } : { label: '概要' });

  const cycleTheme = () => {
    const next = theme === 'system' ? (resolvedDark ? 'light' : 'dark') : theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
  };

  const handleNav = (path: string) => {
    navigate(path);
    setMobileOpen(false);
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800">
      <div className="flex h-12 lg:h-14 items-center justify-between px-4 lg:px-5 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => handleNav('/')}
          className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap"
        >
          MCP Hub
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="メニューを閉じる"
          className="lg:hidden inline-flex items-center justify-center w-11 h-11 -mr-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="メインナビゲーション" className="flex-1 min-h-0 overflow-y-auto px-3 py-4 space-y-5 overscroll-contain">
        {groups.map((group) => {
          const items = navItems.filter((i) => i.group === group);
          return (
            <div key={group}>
              <p className="px-3 mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">{group}</p>
              <ul className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = route.path === item.path;
                  return (
                    <li key={item.path}>
                      <button
                        type="button"
                        onClick={() => handleNav(item.path)}
                        aria-current={active ? 'page' : undefined}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm transition-colors whitespace-nowrap min-h-[44px] lg:min-h-[38px] ${
                          active
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.badge !== undefined && (
                          <span
                            className={`text-xs font-mono tabular-nums font-semibold shrink-0 ${
                              item.badgeTone === 'error'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-slate-200 dark:border-slate-800 p-4 space-y-2 shrink-0 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
            {isSandbox ? 'ローカル体験モード' : activeProfile?.name || '接続済み'}
          </p>
          <p className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
            {isSandbox ? 'サンプルデータ表示中' : activeProfile?.hubUrl || ''}
          </p>
        </div>
        <p
          className={`text-[11px] font-mono tabular-nums truncate ${
            versionMismatch ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-slate-500 dark:text-slate-400'
          }`}
          title={versionMismatch ? 'Hub と WebUI の版が一致しません' : 'Hub と WebUI の版'}
        >
          {formatVersionLabel('Hub', hubVersion)} / {formatVersionLabel('WebUI', webuiVersion)}
        </p>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-x-clip">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-[248px] shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile drawer (その他): sits above the fixed bottom tab bar (z-40) */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex h-[100dvh] max-h-[100dvh]"
          role="dialog"
          aria-modal="true"
          aria-label="メニュー（その他）"
        >
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileOpen(false)} aria-hidden="true" />
          <div className="relative z-10 w-[280px] max-w-[85vw] h-full max-h-[100dvh] shadow-xl">{sidebarContent}</div>
        </div>
      )}

      {/* Main area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 min-h-12 lg:min-h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-3 sm:px-4 lg:px-8 flex items-center justify-between gap-2 sm:gap-4 pt-[env(safe-area-inset-top)]">
          <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="メニューを開く（その他）"
              className="lg:hidden inline-flex items-center justify-center w-11 h-11 -ml-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0 whitespace-nowrap">
              <span className="hidden sm:inline text-slate-500 dark:text-slate-400">MCP Hub</span>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">/</span>
              <span className="font-medium text-slate-900 dark:text-slate-100 truncate">{currentItem.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {/* SSE status: full pill on >=768px, dot only on mobile (kept per #16) */}
            <span
              className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] whitespace-nowrap shrink-0 ${
                sseStatus === 'connected'
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                  : sseStatus === 'connecting' || sseStatus === 'reconnecting'
                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400'
              }`}
              title="リアルタイム更新（SSE /api/admin/events）の接続状態"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  sseStatus === 'connected'
                    ? 'bg-emerald-500'
                    : sseStatus === 'connecting' || sseStatus === 'reconnecting'
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-slate-400'
                }`}
                aria-hidden="true"
              />
              {sseStatus === 'connected'
                ? '接続中'
                : sseStatus === 'connecting'
                  ? '接続中…'
                  : sseStatus === 'reconnecting'
                    ? '再接続中'
                    : '切断'}
            </span>
            {/* Mobile SSE dot (kept in the 48px header per #16) */}
            <span
              className="md:hidden inline-flex items-center justify-center w-8 h-11 shrink-0"
              aria-label={`リアルタイム更新: ${
                sseStatus === 'connected' ? '接続中' : sseStatus === 'reconnecting' ? '再接続中' : sseStatus === 'connecting' ? '接続中…' : '切断'
              }`}
              title={`SSE: ${sseStatus}`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  sseStatus === 'connected'
                    ? 'bg-emerald-500'
                    : sseStatus === 'connecting' || sseStatus === 'reconnecting'
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-slate-400'
                }`}
                aria-hidden="true"
              />
            </span>

            <button
              type="button"
              onClick={() => void triggerReauthModal('本人確認を更新して連続利用時間をリセットします。')}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 tabular-nums font-mono"
              title={`無操作ロックまで ${formatDurationSec(idleLockLeftSec)} / 連続利用上限まで ${formatDurationSec(maxAuthLeftSec)}（クリックで延長）`}
            >
              <span>ロックまで {formatDurationSec(nextLockLeftSec)}</span>
            </button>

            <button
              type="button"
              onClick={cycleTheme}
              aria-label={resolvedDark ? 'ライトテーマに切り替え' : 'ダークテーマに切り替え'}
              className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              {resolvedDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => lockScreen('manual')}
              aria-label="画面をロック"
              className="inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 min-h-[44px] md:min-h-[36px] rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Lock className="w-4 h-4 md:w-3.5 md:h-3.5" />
              <span className="hidden sm:inline">ロック</span>
            </button>
          </div>
        </header>

        {isSandbox && (
          <div className="bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/50 px-3 sm:px-4 lg:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <span>
              サンドボックスモードで表示中（実 Hub へは接続していません）。操作結果はブラウザ内メモリのみに反映されます。
            </span>
            <button
              type="button"
              onClick={() => void lockSession({ callLogout: false, silent: true })}
              className="font-medium underline underline-offset-2 hover:text-amber-700 dark:hover:text-amber-100 whitespace-nowrap min-h-[44px] sm:min-h-0"
            >
              接続画面に戻る
            </button>
          </div>
        )}

        <main className="flex-1 px-3 py-4 sm:px-4 sm:py-6 lg:px-8 lg:py-8 max-w-[1280px] w-full mx-auto min-w-0 pb-[calc(4.5rem+env(safe-area-inset-bottom))] sm:pb-8">
          {children}
        </main>
      </div>

      {/* Mobile bottom tab bar: 概要・承認・監査ログ・メール・PC (#16) */}
      <nav
        aria-label="ボトムナビゲーション"
        className="sm:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)]"
      >
        <ul className="grid grid-cols-5">
          {mobilePrimaryItems.map((item) => {
            const Icon = item.icon;
            const active = route.path === item.path;
            return (
              <li key={item.path}>
                <button
                  type="button"
                  onClick={() => handleNav(item.path)}
                  aria-current={active ? 'page' : undefined}
                  className={`relative w-full min-h-[56px] flex flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium transition-colors ${
                    active
                      ? 'text-blue-700 dark:text-blue-300'
                      : 'text-slate-500 dark:text-slate-400 active:bg-slate-100 dark:active:bg-slate-800'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="truncate max-w-full">{item.mobileLabel || item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={`absolute top-1 right-[calc(50%-20px)] min-w-[16px] h-4 px-1 rounded-full text-[9px] font-mono leading-4 text-center ${
                        item.badgeTone === 'error' ? 'bg-red-600 text-white' : 'bg-amber-500 text-white'
                      }`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
