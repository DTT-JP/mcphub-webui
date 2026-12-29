/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect } from 'react';
import { HubProvider, useHub } from './context/HubContext';
import { AppShell } from './components/AppShell';
import { AuthScreen } from './components/AuthScreen';
import { LockOverlay } from './components/LockOverlay';
import { OAuthConsentView } from './components/OAuthConsentView';
import { ReauthModal } from './components/ReauthModal';
import { SessionExpiredModal } from './components/SessionExpiredModal';
import { ToastHost } from './components/ToastHost';
import { OverviewView } from './views/OverviewView';
import { ActivityView } from './views/ActivityView';
import { LogsView } from './views/LogsView';
import { BriefingView } from './views/BriefingView';
import { ApprovalsView } from './views/ApprovalsView';
import { StopsView } from './views/StopsView';
import { DevicesView } from './views/DevicesView';
import { FilesView } from './views/FilesView';
import { CommsView } from './views/CommsView';
import { AiTasksView } from './views/AiTasksView';
import { PrincipalsView } from './views/PrincipalsView';
import { ClientsView } from './views/ClientsView';
import { SettingsView } from './views/SettingsView';
import { KeysView } from './views/KeysView';
import { screenLogsRedirectTarget } from './lib/route';

/** Legacy `/screen-logs` entry → unified audit log `/audit?kind=op` (#8). */
function ScreenLogsRedirect() {
  const { route, navigate } = useHub();
  const target = screenLogsRedirectTarget(route.search);
  useEffect(() => {
    navigate(target, { replace: true });
  }, [target, navigate]);
  return null;
}

function RouterContent() {
  const { isAuthenticated, isLocked, route } = useHub();

  if (!isAuthenticated) {
    return <AuthScreen />;
  }

  if (isLocked) {
    return <LockOverlay />;
  }

  let view = <OverviewView />;
  switch (route.path) {
    case '/':
      view = <OverviewView />;
      break;
    case '/activity':
      view = <ActivityView />;
      break;
    case '/screen-logs':
      view = <ScreenLogsRedirect />;
      break;
    case '/briefing':
      view = <BriefingView />;
      break;
    case '/oauth':
      view = <OAuthConsentView />;
      break;
    case '/approvals':
      view = <ApprovalsView />;
      break;
    case '/stops':
      view = <StopsView />;
      break;
    case '/devices':
      view = <DevicesView />;
      break;
    case '/files':
      view = <FilesView />;
      break;
    case '/comms':
      view = <CommsView />;
      break;
    case '/board':
      view = <CommsView />;
      break;
    case '/ai':
      view = <AiTasksView />;
      break;
    case '/principals':
      view = <PrincipalsView />;
      break;
    case '/clients':
      view = <ClientsView />;
      break;
    case '/settings':
      view = <SettingsView />;
      break;
    case '/audit':
      view = <LogsView />;
      break;
    case '/keys':
      view = <KeysView />;
      break;
    default:
      view = <OverviewView />;
  }

  return <AppShell>{view}</AppShell>;
}

export default function App() {
  return (
    <HubProvider>
      <RouterContent />
      <ReauthModal />
      <SessionExpiredModal />
      <ToastHost />
    </HubProvider>
  );
}
