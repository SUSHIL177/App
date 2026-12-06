import { Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from './auth';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import ApplicationsPage from './pages/ApplicationsPage';
import WorkflowsPage from './pages/WorkflowsPage';
import WorkflowDetailPage from './pages/WorkflowDetailPage';
import ExecutionsPage from './pages/ExecutionsPage';
import ExecutionDetailPage from './pages/ExecutionDetailPage';
import ReportsPage from './pages/ReportsPage';
import SecurityPage from './pages/SecurityPage';
import RecorderPage from './pages/RecorderPage';
import SettingsPage from './pages/SettingsPage';

const NAV = [
  { to: '/', label: 'Dashboard', icon: '▦' },
  { to: '/applications', label: 'Applications', icon: '▣' },
  { to: '/workflows', label: 'Workflows', icon: '◈' },
  { to: '/recorder', label: 'Browser Recorder', icon: '⏺' },
  { to: '/executions', label: 'Execution Center', icon: '▶' },
  { to: '/reports', label: 'Reports & Analytics', icon: '☰' },
  { to: '/security', label: 'Security & Audit', icon: '⛨' },
  { to: '/settings', label: 'Settings', icon: '⚙' },
];

function Shell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="flex h-full">
      <aside className="w-60 shrink-0 border-r border-line bg-surface-raised flex flex-col">
        <div className="px-5 py-5 border-b border-line">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center text-white font-bold text-sm">U</div>
            <div>
              <div className="font-semibold text-sm leading-tight">UAP Platform</div>
              <div className="text-[11px] text-ink-faint">Automation & Orchestration</div>
            </div>
          </div>
        </div>
        <nav className="flex-1 py-3 px-2.5 space-y-0.5 overflow-y-auto">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors ${
                  isActive ? 'bg-accent-soft text-accent font-medium dark:bg-accent/20 dark:text-indigo-300' : 'text-ink-muted hover:bg-surface-overlay hover:text-ink'
                }`
              }
            >
              <span className="w-4 text-center opacity-70">{item.icon}</span>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="px-4 py-4 border-t border-line">
          <div className="text-sm font-medium truncate">{user?.displayName}</div>
          <div className="text-xs text-ink-faint capitalize mb-2">{user?.role?.replace('_', ' ')}</div>
          <button
            className="btn-ghost text-xs w-full justify-center"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-ink-faint text-sm">Loading…</div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <Shell>{children}</Shell>;
}

function Page({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="p-8 max-w-[1400px]">
      <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="text-sm text-ink-muted mt-1">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export { Page };

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/" element={<RequireAuth><DashboardPage /></RequireAuth>} />
      <Route path="/applications" element={<RequireAuth><ApplicationsPage /></RequireAuth>} />
      <Route path="/workflows" element={<RequireAuth><WorkflowsPage /></RequireAuth>} />
      <Route path="/workflows/:id" element={<RequireAuth><WorkflowDetailPage /></RequireAuth>} />
      <Route path="/recorder" element={<RequireAuth><RecorderPage /></RequireAuth>} />
      <Route path="/executions" element={<RequireAuth><ExecutionsPage /></RequireAuth>} />
      <Route path="/executions/:id" element={<RequireAuth><ExecutionDetailPage /></RequireAuth>} />
      <Route path="/reports" element={<RequireAuth><ReportsPage /></RequireAuth>} />
      <Route path="/security" element={<RequireAuth><SecurityPage /></RequireAuth>} />
      <Route path="/settings" element={<RequireAuth><SettingsPage /></RequireAuth>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
