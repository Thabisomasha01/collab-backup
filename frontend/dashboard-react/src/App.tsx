import React from 'react';
import styles from './App.module.css';
import { Brainstorm } from './components/Brainstorm';
import { CallOverlay } from './components/CallOverlay';
import { CallRingtone } from './components/CallOverlay/CallRingtone';
import { StreamProviderShell } from './components/StreamProviderShell';
import { Header } from './components/Header';
import { Home } from './components/Home';
import { MeetingModal } from './components/MeetingModal';
import { Meetings } from './components/Meetings';
import { Messages } from './components/Messages';
import { Modals } from './components/Modals';
import { Notifications } from './components/Notifications';
import { ProjectBoard } from './components/ProjectBoard';
import { ProjectProgressAside } from './components/ProjectProgressAside';
import { ProjectStickyNotes } from './components/ProjectStickyNotes';
import { Settings } from './components/Settings';
import { Sidebar } from './components/Sidebar';
import { WorkspaceConsole } from './components/WorkspaceConsole';
import { DashboardProvider, useDashboard } from './context/DashboardContext';
import { MessagesCallProvider } from './context/MessagesCallContext';
import { createClassNames } from './utils/cx';

const cx = createClassNames(styles);

const AuthGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { authReady, firebaseUser } = useDashboard();

  if (!authReady) {
    return <div className={cx('auth-loading')} role="status" aria-live="polite" />;
  }

  if (!firebaseUser) {
    return <div className={cx('auth-loading')} role="status" aria-live="polite" />;
  }

  return <>{children}</>;
};

const DashboardShell: React.FC = () => {
  const {
    activeView,
    isMobileSidebarOpen,
    setMobileSidebarOpen,
    asideTaskId
  } = useDashboard();

  const isMessagesView = activeView === 'Messages';
  const renderActiveView = () => {
    switch (activeView) {
      case 'Workspace':
      case 'Overview':
        return <Home />;
      case 'Meetings':
      case 'Calendar':
        return <Meetings />;
      case 'Messages':
        return <Messages />;
      case 'Brainstorm':
        return <Brainstorm />;
      case 'Admin Console':
        return <WorkspaceConsole />;
      case 'Settings':
        return <Settings />;
      case 'Notifications':
        return <Notifications />;
      case 'My Tasks':
      default:
        return <ProjectBoard />;
    }
  };

  return (
    <div className={cx('app-shell')}>
      <Sidebar />

      <button
        type="button"
        className={cx('sidebar-backdrop', isMobileSidebarOpen && 'is-visible')}
        aria-label="Close navigation sidebar"
        onClick={() => setMobileSidebarOpen(false)}
      />

      <div className={cx('main-content', isMessagesView && 'messages-view-active')}>
        <Header />

        <main className={cx('workspace', isMessagesView && 'messages-active')}>
          {isMessagesView ? (
            <Messages />
          ) : (
            <div className={cx('workspace-split-layout')}>
              <div className={cx('workspace-main-panel')}>
                {renderActiveView()}
              </div>
            </div>
          )}

          <ProjectStickyNotes />
          {asideTaskId !== null && <ProjectProgressAside />}
        </main>
      </div>

      <CallOverlay />
      <CallRingtone />
      <MeetingModal />
      <Modals />
    </div>
  );
};

const StreamDashboardShell: React.FC = () => {
  const { authReady, firebaseUser, currentUser } = useDashboard();
  return (
    <StreamProviderShell
      uid={authReady ? firebaseUser?.uid || null : null}
      name={currentUser.name || firebaseUser?.email?.split('@')[0] || 'Collab User'}
    >
      <MessagesCallProvider>
        <DashboardShell />
      </MessagesCallProvider>
    </StreamProviderShell>
  );
};

export const App: React.FC = () => (
  <DashboardProvider>
    <AuthGate>
      <StreamDashboardShell />
    </AuthGate>
  </DashboardProvider>
);

export default App;
