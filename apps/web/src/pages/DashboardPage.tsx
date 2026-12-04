import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Page } from '../App';

interface Overview {
  byStatus: { status: string; count: number }[];
  workflowCount: number;
  appsByStatus: { status: string; count: number }[];
  recentFailures: { id: string; workflow_id: string; status: string; environment: string; error_json: string | null; created_at: string }[];
  trend: { day: string; total: number; succeeded: number; failed: number }[];
  activeExecutions: number;
}

const STATUS_COLORS: Record<string, string> = {
  succeeded: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  failed: 'bg-red-500/15 text-red-600 dark:text-red-400',
  running: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  pending: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  waiting_approval: 'bg-orange-500/15 text-orange-600 dark:text-orange-400',
  cancelled: 'bg-slate-500/15 text-slate-500',
  stopped: 'bg-slate-500/15 text-slate-500',
};

function countBy(list: { status: string; count: number }[], status: string): number {
  return list.find((x) => x.status === status)?.count ?? 0;
}

export default function DashboardPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get<Overview>('/executions/stats/overview')
        .then((r) => alive && setData(r))
        .catch((e) => alive && setError(String(e.message ?? e)));
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const total = data?.byStatus.reduce((a, b) => a + b.count, 0) ?? 0;
  const succeeded = countBy(data?.byStatus ?? [], 'succeeded');
  const failed = countBy(data?.byStatus ?? [], 'failed');
  const maxTrend = Math.max(1, ...(data?.trend.map((t) => t.total) ?? [1]));

  return (
    <Page title="Dashboard" subtitle="Platform-wide execution health and activity">
      {error && <div className="mb-4 text-sm text-red-500">{error}</div>}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4 mb-6">
        {[
          { label: 'Workflows', value: data?.workflowCount ?? '—', accent: false },
          { label: 'Total executions', value: total, accent: false },
          { label: 'Succeeded', value: succeeded, accent: true, tone: 'text-emerald-500' },
          { label: 'Failed', value: failed, accent: true, tone: 'text-red-500' },
          { label: 'Active now', value: data?.activeExecutions ?? '—', accent: false },
          {
            label: 'Apps connected',
            value: countBy(data?.appsByStatus ?? [], 'configured') + countBy(data?.appsByStatus ?? [], 'connected'),
            accent: false,
          },
        ].map((c) => (
          <div key={c.label} className="card p-4">
            <div className="text-[11px] uppercase tracking-wide text-ink-faint font-semibold">{c.label}</div>
            <div className={`text-2xl font-bold mt-1 ${c.tone ?? ''}`}>{c.value}</div>
          </div>
        ))}
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="card p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold">Execution trend (14 days)</h2>
            <Link to="/executions" className="text-xs text-accent hover:underline">
              View all →
            </Link>
          </div>
          {data && data.trend.length > 0 ? (
            <div className="flex items-end gap-1.5 h-40">
              {data.trend.map((t) => (
                <div key={t.day} className="flex-1 flex flex-col justify-end gap-0.5 group relative" title={`${t.day}: ${t.total} total, ${t.succeeded} ok, ${t.failed} failed`}>
                  <div
                    className="w-full bg-red-400/80 rounded-t"
                    style={{ height: `${(t.failed / maxTrend) * 140}px`, minHeight: t.failed > 0 ? 3 : 0 }}
                  />
                  <div
                    className="w-full bg-emerald-400/80 rounded-t"
                    style={{ height: `${(t.succeeded / maxTrend) * 140}px`, minHeight: t.succeeded > 0 ? 3 : 0 }}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="h-40 flex items-center justify-center text-sm text-ink-faint">No executions yet — run a workflow to see trends.</div>
          )}
          <div className="flex gap-4 mt-3 text-[11px] text-ink-muted">
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-400/80" /> Succeeded</span>
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-red-400/80" /> Failed</span>
          </div>
        </div>

        <div className="card p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold">Recent failures</h2>
          </div>
          {data && data.recentFailures.length > 0 ? (
            <ul className="space-y-3">
              {data.recentFailures.map((f) => (
                <li key={f.id} className="border-b border-line pb-3 last:border-0 last:pb-0">
                  <Link to={`/executions/${f.id}`} className="text-sm font-medium hover:text-accent truncate block">
                    {f.workflow_id}
                  </Link>
                  <div className="flex items-center gap-2 mt-1">
                    <span className={`badge ${STATUS_COLORS[f.status] ?? ''}`}>{f.status}</span>
                    <span className="text-[11px] text-ink-faint">{f.environment}</span>
                    <span className="text-[11px] text-ink-faint">{new Date(f.created_at).toLocaleString()}</span>
                  </div>
                  {f.error_json && (
                    <div className="text-[11px] text-red-500/90 mt-1 truncate">{JSON.parse(f.error_json).message}</div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-sm text-ink-faint">No failures recorded. 🎉</div>
          )}
        </div>
      </div>
    </Page>
  );
}
