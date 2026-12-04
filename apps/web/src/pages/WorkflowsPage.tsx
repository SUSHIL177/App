import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Page } from '../App';

interface WorkflowRow {
  id: string;
  name: string;
  version: string;
  enabled: number;
  updated_at: string;
  execution_count: number;
  created_by_name: string | null;
}

const SAMPLE_WORKFLOW = {
  schemaVersion: 1,
  id: 'sample_order_check',
  name: 'Sample — Order status check',
  description: 'Fetch an order from the demo API, validate the response, and assert business rules.',
  version: '1.0.0',
  environments: ['dev'],
  inputs: {
    orderId: { type: 'string', required: true, description: 'Business order id' },
  },
  execution: { riskLevel: 'low', defaultTimeoutMs: 30000 },
  steps: [
    {
      id: 'fetch_order',
      name: 'Fetch order',
      type: 'api',
      operation: 'http.request',
      inputs: { method: 'GET', url: '/get', expectStatus: 200 },
      retry: { maxAttempts: 3, initialDelayMs: 500, backoff: 'exponential' },
    },
    {
      id: 'check_payload',
      name: 'Payload must be present',
      type: 'validate',
      operation: 'transform.assert',
      inputs: { expression: 'exists(steps.fetch_order.output.body)', message: 'Order payload missing' },
    },
    {
      id: 'report',
      name: 'Summarize',
      type: 'transform',
      operation: 'transform.template',
      inputs: { template: 'Order {{ inputs.orderId }} checked at {{ now() }}' },
    },
  ],
  finalValidation: [
    { id: 'payload_ok', expression: 'exists(steps.fetch_order.output.body)', message: 'Final check: payload exists' },
  ],
};

export default function WorkflowsPage() {
  const [workflows, setWorkflows] = useState<WorkflowRow[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [json, setJson] = useState(JSON.stringify(SAMPLE_WORKFLOW, null, 2));
  const [issues, setIssues] = useState<{ path: string; message: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.get<{ workflows: WorkflowRow[] }>('/workflows').then((r) => setWorkflows(r.workflows));
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);

  async function validateOnly() {
    setError(null);
    setIssues(null);
    try {
      const def = JSON.parse(json);
      const r = await api.post<{ valid: boolean; issues: { path: string; message: string }[] }>('/workflows/validate', def);
      setIssues(r.issues);
      if (r.valid) setIssues([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    setIssues(null);
    try {
      const def = JSON.parse(json);
      await api.post('/workflows', def);
      setEditorOpen(false);
      await load();
    } catch (err: any) {
      if (err?.body?.issues) setIssues(err.body.issues);
      setError(err?.body?.error ?? err.message ?? String(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!confirm(`Delete workflow "${id}" and all its versions?`)) return;
    await api.del(`/workflows/${id}`);
    await load();
  }

  return (
    <Page
      title="Workflow Builder"
      subtitle="Versioned, JSON-based workflow definitions — validate, save, and execute without touching platform code"
      actions={
        <>
          <button className="btn-ghost" onClick={() => setEditorOpen((s) => !s)}>
            {editorOpen ? 'Close editor' : 'New / edit workflow (JSON)'}
          </button>
        </>
      }
    >
      {error && <div className="mb-4 text-sm text-red-500 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}

      {editorOpen && (
        <div className="card p-5 mb-6">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold">Workflow definition (schema v1)</h3>
            <div className="flex gap-2">
              <button className="btn-ghost text-xs" onClick={validateOnly}>
                Validate
              </button>
              <button className="btn-primary text-xs" onClick={save} disabled={busy}>
                {busy ? 'Saving…' : 'Save workflow'}
              </button>
            </div>
          </div>
          <textarea
            className="input font-mono text-xs h-96 resize-y leading-relaxed"
            value={json}
            onChange={(e) => setJson(e.target.value)}
            spellCheck={false}
          />
          {issues && issues.length > 0 && (
            <ul className="mt-3 space-y-1">
              {issues.map((i, idx) => (
                <li key={idx} className="text-xs text-red-500">
                  <code className="font-mono">{i.path}</code> — {i.message}
                </li>
              ))}
            </ul>
          )}
          {issues && issues.length === 0 && <div className="mt-3 text-xs text-emerald-500">✓ Validation passed</div>}
        </div>
      )}

      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-faint">
              <th className="px-5 py-3 font-semibold">Workflow</th>
              <th className="px-4 py-3 font-semibold">Version</th>
              <th className="px-4 py-3 font-semibold">Runs</th>
              <th className="px-4 py-3 font-semibold">Updated</th>
              <th className="px-4 py-3 font-semibold">Author</th>
              <th className="px-4 py-3 font-semibold text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {workflows.map((w) => (
              <tr key={`${w.id}:${w.version}`} className="border-b border-line last:border-0 hover:bg-surface-overlay/50">
                <td className="px-5 py-3">
                  <Link to={`/workflows/${w.id}`} className="font-medium hover:text-accent">
                    {w.name}
                  </Link>
                  <div className="text-[11px] text-ink-faint font-mono">{w.id}</div>
                </td>
                <td className="px-4 py-3 font-mono text-xs">v{w.version}</td>
                <td className="px-4 py-3">{w.execution_count}</td>
                <td className="px-4 py-3 text-xs text-ink-muted">{new Date(w.updated_at).toLocaleString()}</td>
                <td className="px-4 py-3 text-xs text-ink-muted">{w.created_by_name ?? '—'}</td>
                <td className="px-4 py-3 text-right">
                  <Link to={`/workflows/${w.id}`} className="btn-ghost text-xs mr-2">
                    Open
                  </Link>
                  <button className="btn-ghost text-xs text-red-500" onClick={() => remove(w.id)}>
                    Delete
                  </button>
                </td>
              </tr>
            ))}
            {workflows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-5 py-10 text-center text-ink-faint text-sm">
                  No workflows yet. Open the editor and save the sample to get started.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
