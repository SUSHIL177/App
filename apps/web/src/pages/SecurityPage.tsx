import { useEffect, useState } from 'react';
import { api } from '../api';
import { Page } from '../App';
import { useAuth } from '../auth';

interface AuditEntry {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  environment: string | null;
  detail_json: string | null;
}

export default function SecurityPage() {
  const { user } = useAuth();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [stop, setStop] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const isAdmin = user?.role === 'admin';

  const load = () =>
    api
      .get<{ entries: AuditEntry[] }>('/security/audit?limit=300')
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(e.message));

  useEffect(() => {
    load();
    api.get<{ engaged: boolean }>('/security/emergency-stop').then((r) => setStop(r.engaged)).catch(() => {});
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, []);

  async function toggleStop() {
    const next = !stop;
    if (next && !confirm('Engage EMERGENCY STOP? All running and future executions will halt immediately.')) return;
    try {
      await api.post('/security/emergency-stop', { engage: next });
      setStop(next);
      setNotice(next ? 'Emergency stop ENGAGED — executions are halted.' : 'Emergency stop released.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <Page
      title="Security & Audit"
      subtitle="Audit trail, emergency controls, and access governance"
      actions={
        isAdmin && (
          <button className={stop ? 'btn-primary' : 'btn-danger'} onClick={toggleStop}>
            {stop ? 'Release emergency stop' : '⛨ Engage emergency stop'}
          </button>
        )
      }
    >
      {error && <div className="mb-4 text-sm text-red-500">{error}</div>}
      {notice && <div className="mb-4 text-sm text-amber-600 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">{notice}</div>}

      <div className={`card p-4 mb-6 flex items-center gap-3 ${stop ? 'border-red-500/50' : ''}`}>
        <span className={`w-3 h-3 rounded-full ${stop ? 'bg-red-500 animate-pulse' : 'bg-emerald-500'}`} />
        <div>
          <div className="text-sm font-semibold">{stop ? 'EMERGENCY STOP ENGAGED' : 'Platform operating normally'}</div>
          <div className="text-xs text-ink-muted">
            {stop ? 'The orchestration engine rejects all new steps until released.' : 'No emergency conditions detected.'}
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b border-line">
          <h2 className="text-sm font-semibold">Audit history (append-only)</h2>
        </div>
        <div className="max-h-[600px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-surface-raised">
              <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-faint">
                <th className="px-5 py-2.5 font-semibold">Time</th>
                <th className="px-4 py-2.5 font-semibold">Actor</th>
                <th className="px-4 py-2.5 font-semibold">Action</th>
                <th className="px-4 py-2.5 font-semibold">Resource</th>
                <th className="px-4 py-2.5 font-semibold">Env</th>
                <th className="px-4 py-2.5 font-semibold">Detail</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-b border-line last:border-0 hover:bg-surface-overlay/50">
                  <td className="px-5 py-2.5 text-xs text-ink-muted whitespace-nowrap">{new Date(e.at).toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-xs font-medium">{e.actor ?? 'system'}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`badge ${
                        e.action.includes('failed') || e.action.includes('denied') || e.action.includes('emergency')
                          ? 'bg-red-500/15 text-red-500'
                          : e.action.includes('login')
                            ? 'bg-blue-500/15 text-blue-500'
                            : 'bg-surface-overlay text-ink-muted'
                      }`}
                    >
                      {e.action}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-xs">
                    {e.resource_type}
                    {e.resource_id && <span className="text-ink-faint font-mono"> · {e.resource_id}</span>}
                  </td>
                  <td className="px-4 py-2.5 text-xs">{e.environment ?? '—'}</td>
                  <td className="px-4 py-2.5 text-[11px] font-mono text-ink-faint max-w-[280px] truncate">
                    {e.detail_json ?? '—'}
                  </td>
                </tr>
              ))}
              {entries.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-ink-faint text-sm">
                    No audit entries yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Page>
  );
}
