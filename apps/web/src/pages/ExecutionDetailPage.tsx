import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { Page } from '../App';

interface StepRun {
  id: string;
  step_id: string;
  step_name: string;
  step_type: string;
  attempt: number;
  status: string;
  output_json: string | null;
  error_json: string | null;
  validation_json: string | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
}

interface Detail {
  execution: {
    id: string;
    workflow_id: string;
    workflow_version: string;
    status: string;
    environment: string;
    correlation_id: string | null;
    business_key: string | null;
    started_at: string | null;
    finished_at: string | null;
    error_json: string | null;
  };
  workflowName: string;
  steps: StepRun[];
  approvals: { id: string; step_id: string; required_role: string; status: string; requested_at: string }[];
  running: boolean;
}

const STATUS_STYLES: Record<string, string> = {
  succeeded: 'bg-emerald-500/15 text-emerald-500',
  failed: 'bg-red-500/15 text-red-500',
  running: 'bg-blue-500/15 text-blue-500',
  waiting: 'bg-orange-500/15 text-orange-500',
  skipped: 'bg-slate-500/15 text-slate-400',
  cancelled: 'bg-slate-500/15 text-slate-400',
};

export default function ExecutionDetailPage() {
  const { id } = useParams();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reportPath, setReportPath] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<Detail>(`/executions/${id}`)
      .then(setDetail)
      .catch((e) => setError(e.message));
  }, [id]);

  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);

  async function act(action: 'cancel' | 'recover' | 'report') {
    try {
      if (action === 'report') {
        const r = await api.post<{ htmlPath: string }>(`/executions/${id}/report`);
        setReportPath(r.htmlPath);
        window.open(`/api/reports/${id}/html`, '_blank');
        return;
      }
      await api.post(`/executions/${id}/${action}`, action === 'recover' ? {} : undefined);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function decide(approvalId: string, decision: 'approved' | 'rejected') {
    try {
      await api.post(`/executions/${id}/approve`, { approvalId, decision, comment: 'via UI' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const exec = detail?.execution;
  const isActive = exec && ['pending', 'running', 'waiting_approval', 'waiting_async'].includes(exec.status);
  const pendingApproval = detail?.approvals.find((a) => a.status === 'pending');

  return (
    <Page
      title={detail ? `${detail.workflowName}` : 'Execution'}
      subtitle={exec ? `${exec.id} · ${exec.environment} · ${exec.correlation_id ?? ''}` : 'Loading…'}
      actions={
        detail && (
          <div className="flex gap-2">
            <Link to="/executions" className="btn-ghost">
              ← All executions
            </Link>
            {isActive && exec!.status !== 'waiting_approval' && (
              <button className="btn-danger text-xs" onClick={() => act('cancel')}>
                Cancel
              </button>
            )}
            {(exec!.status === 'failed' || exec!.status === 'stopped') && (
              <button className="btn-ghost text-xs" onClick={() => act('recover')}>
                Recover
              </button>
            )}
            <button className="btn-primary text-xs" onClick={() => act('report')}>
              Generate report
            </button>
          </div>
        )
      }
    >
      {error && <div className="mb-4 text-sm text-red-500 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}
      {reportPath && (
        <div className="mb-4 text-xs text-ink-muted bg-surface-overlay rounded-lg px-3 py-2 font-mono">Report saved: {reportPath}</div>
      )}

      {pendingApproval && (
        <div className="card p-4 mb-5 border-orange-500/40 flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-orange-500">Approval required — step “{pendingApproval.step_id}”</div>
            <div className="text-xs text-ink-muted">Required role: {pendingApproval.required_role}</div>
          </div>
          <div className="flex gap-2">
            <button className="btn-primary text-xs" onClick={() => decide(pendingApproval.id, 'approved')}>
              Approve
            </button>
            <button className="btn-danger text-xs" onClick={() => decide(pendingApproval.id, 'rejected')}>
              Reject
            </button>
          </div>
        </div>
      )}

      {exec?.error_json && (
        <div className="card p-4 mb-5 border-red-500/40">
          <div className="text-xs font-semibold text-red-500 uppercase tracking-wide mb-1">Execution error</div>
          <pre className="text-xs font-mono text-red-400 overflow-auto">{JSON.stringify(JSON.parse(exec.error_json), null, 2)}</pre>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b border-line flex items-center justify-between">
          <h2 className="text-sm font-semibold">Step timeline</h2>
          {exec && <span className={`badge ${STATUS_STYLES[exec.status] ?? 'bg-surface-overlay text-ink-muted'}`}>{exec.status}</span>}
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-faint">
              <th className="px-5 py-2.5 font-semibold">Step</th>
              <th className="px-4 py-2.5 font-semibold">Type</th>
              <th className="px-4 py-2.5 font-semibold">Attempt</th>
              <th className="px-4 py-2.5 font-semibold">Status</th>
              <th className="px-4 py-2.5 font-semibold">Duration</th>
              <th className="px-4 py-2.5 font-semibold"></th>
            </tr>
          </thead>
          <tbody>
            {detail?.steps.map((s) => (
              <Fragment key={s.id}>
                <tr className="border-b border-line hover:bg-surface-overlay/50">
                  <td className="px-5 py-3">
                    <div className="font-medium">{s.step_name}</div>
                    <div className="text-[11px] font-mono text-ink-faint">{s.step_id}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="badge bg-surface-overlay text-ink-muted">{s.step_type}</span>
                  </td>
                  <td className="px-4 py-3 text-xs">{s.attempt}</td>
                  <td className="px-4 py-3">
                    <span className={`badge ${STATUS_STYLES[s.status] ?? 'bg-surface-overlay text-ink-muted'}`}>{s.status}</span>
                    {s.validation_json && JSON.parse(s.validation_json).length > 0 && (
                      <div className="text-[11px] mt-1">
                        {JSON.parse(s.validation_json).map((v: { id: string; passed: boolean }) => (
                          <span key={v.id} className={v.passed ? 'text-emerald-500' : 'text-red-500'}>
                            {v.passed ? '✓' : '✗'} {v.id}{' '}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs">{s.duration_ms !== null ? `${s.duration_ms} ms` : '—'}</td>
                  <td className="px-4 py-3 text-right">
                    {(s.output_json || s.error_json) && (
                      <button className="btn-ghost text-xs" onClick={() => setExpanded(expanded === s.id ? null : s.id)}>
                        {expanded === s.id ? 'Hide' : 'Details'}
                      </button>
                    )}
                  </td>
                </tr>
                {expanded === s.id && (
                  <tr className="border-b border-line bg-surface-overlay/40">
                    <td colSpan={6} className="px-5 py-3">
                      {s.error_json && (
                        <pre className="text-xs font-mono text-red-400 mb-2 overflow-auto">{JSON.stringify(JSON.parse(s.error_json), null, 2)}</pre>
                      )}
                      {s.output_json && (
                        <pre className="text-xs font-mono text-ink-muted overflow-auto max-h-64">{JSON.stringify(JSON.parse(s.output_json), null, 2)}</pre>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {detail && detail.steps.length === 0 && (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-ink-faint text-sm">
                  {detail.running ? 'Execution is starting…' : 'No steps recorded.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
