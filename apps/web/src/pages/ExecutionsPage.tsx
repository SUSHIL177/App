import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Page } from '../App';

interface ExecutionRow {
  id: string;
  workflow_id: string;
  workflow_version: string;
  status: string;
  environment: string;
  correlation_id: string | null;
  business_key: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  error_json: string | null;
}

const STATUS_STYLES: Record<string, string> = {
  succeeded: 'bg-emerald-500/15 text-emerald-500',
  failed: 'bg-red-500/15 text-red-500',
  running: 'bg-blue-500/15 text-blue-500',
  pending: 'bg-amber-500/15 text-amber-500',
  waiting_approval: 'bg-orange-500/15 text-orange-500',
  waiting_async: 'bg-orange-500/15 text-orange-500',
  cancelled: 'bg-slate-500/15 text-slate-400',
  stopped: 'bg-slate-500/15 text-slate-400',
};

export default function ExecutionsPage() {
  const [rows, setRows] = useState<ExecutionRow[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState('');
  const [env, setEnv] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (env) qs.set('environment', env);
    qs.set('limit', '100');
    const load = () =>
      api
        .get<{ executions: ExecutionRow[]; total: number }>(`/executions?${qs}`)
        .then((r) => {
          if (alive) {
            setRows(r.executions);
            setTotal(r.total);
          }
        })
        .catch((e) => alive && setError(e.message));
    load();
    const t = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [status, env]);

  return (
    <Page title="Execution Center" subtitle={`${total} executions — live status refreshes every 4 seconds`}>
      {error && <div className="mb-4 text-sm text-red-500">{error}</div>}
      <div className="flex gap-3 mb-4">
        <select className="input w-48" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {['pending', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select className="input w-40" value={env} onChange={(e) => setEnv(e.target.value)}>
          <option value="">All environments</option>
          {['dev', 'qa', 'stage', 'uat', 'prod'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>

      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-faint">
              <th className="px-5 py-3 font-semibold">Execution</th>
              <th className="px-4 py-3 font-semibold">Workflow</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3 font-semibold">Env</th>
              <th className="px-4 py-3 font-semibold">Correlation</th>
              <th className="px-4 py-3 font-semibold">Started</th>
              <th className="px-4 py-3 font-semibold">Duration</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const start = r.started_at ? Date.parse(r.started_at) : null;
              const end = r.finished_at ? Date.parse(r.finished_at) : null;
              const dur = start ? ((end ?? Date.now()) - start) / 1000 : null;
              return (
                <tr key={r.id} className="border-b border-line last:border-0 hover:bg-surface-overlay/50">
                  <td className="px-5 py-3">
                    <Link to={`/executions/${r.id}`} className="font-mono text-xs text-accent hover:underline">
                      {r.id}
                    </Link>
                    {r.business_key && <div className="text-[11px] text-ink-faint">key: {r.business_key}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{r.workflow_id}</div>
                    <div className="text-[11px] text-ink-faint font-mono">v{r.workflow_version}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`badge ${STATUS_STYLES[r.status] ?? 'bg-surface-overlay text-ink-muted'}`}>{r.status}</span>
                    {r.error_json && <div className="text-[11px] text-red-500 mt-1 max-w-[200px] truncate">{JSON.parse(r.error_json).message}</div>}
                  </td>
                  <td className="px-4 py-3 text-xs">{r.environment}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-muted">{r.correlation_id ?? '—'}</td>
                  <td className="px-4 py-3 text-xs text-ink-muted">{r.started_at ? new Date(r.started_at).toLocaleString() : '—'}</td>
                  <td className="px-4 py-3 text-xs">{dur !== null ? `${dur.toFixed(1)}s` : '—'}</td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-5 py-10 text-center text-ink-faint text-sm">
                  No executions yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
