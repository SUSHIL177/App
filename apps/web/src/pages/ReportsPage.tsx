import { useEffect, useState } from 'react';
import { api } from '../api';
import { Page } from '../App';

interface ReportSummary {
  executionId: string;
  workflow: string;
  status: string;
  environment: string;
  generatedAt: string;
  summary: { totalSteps: number; successRate: number; byStatus?: Record<string, number> };
  htmlPath: string;
}

export default function ReportsPage() {
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ reports: ReportSummary[] }>('/reports')
      .then((r) => setReports(r.reports))
      .catch((e) => setError(e.message));
  }, []);

  return (
    <Page title="Reports & Analytics" subtitle="Consolidated HTML + JSON execution reports — confidential values are masked">
      {error && <div className="mb-4 text-sm text-red-500">{error}</div>}
      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-faint">
              <th className="px-5 py-3 font-semibold">Execution</th>
              <th className="px-4 py-3 font-semibold">Workflow</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3 font-semibold">Env</th>
              <th className="px-4 py-3 font-semibold">Steps</th>
              <th className="px-4 py-3 font-semibold">Success</th>
              <th className="px-4 py-3 font-semibold">Generated</th>
              <th className="px-4 py-3 font-semibold text-right">Open</th>
            </tr>
          </thead>
          <tbody>
            {reports.map((r) => (
              <tr key={r.executionId} className="border-b border-line last:border-0 hover:bg-surface-overlay/50">
                <td className="px-5 py-3 font-mono text-xs text-accent">{r.executionId}</td>
                <td className="px-4 py-3">{r.workflow}</td>
                <td className="px-4 py-3">
                  <span
                    className={`badge ${
                      r.status === 'succeeded' ? 'bg-emerald-500/15 text-emerald-500' : r.status === 'failed' ? 'bg-red-500/15 text-red-500' : 'bg-surface-overlay text-ink-muted'
                    }`}
                  >
                    {r.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-xs">{r.environment}</td>
                <td className="px-4 py-3 text-xs">{r.summary?.totalSteps ?? '—'}</td>
                <td className="px-4 py-3 text-xs font-semibold">{r.summary?.successRate ?? '—'}%</td>
                <td className="px-4 py-3 text-xs text-ink-muted">{r.generatedAt ? new Date(r.generatedAt).toLocaleString() : '—'}</td>
                <td className="px-4 py-3 text-right">
                  <a className="btn-ghost text-xs" href={`/api/reports/${r.executionId}/html`} target="_blank" rel="noreferrer">
                    HTML ↗
                  </a>
                </td>
              </tr>
            ))}
            {reports.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-10 text-center text-ink-faint text-sm">
                  No reports yet. Open an execution and click “Generate report”.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
