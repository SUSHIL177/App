import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { Page } from '../App';

interface WorkflowDetail {
  workflow: {
    id: string;
    name: string;
    version: string;
    enabled: number;
    definition: Record<string, unknown> & { steps?: StepLike[]; inputs?: Record<string, { required?: boolean; type: string }> };
    updated_at: string;
  };
}

interface StepLike {
  id: string;
  name: string;
  type: string;
  operation?: string;
  when?: string;
  description?: string;
}

const TYPE_COLORS: Record<string, string> = {
  api: 'bg-blue-500/15 text-blue-500',
  browser: 'bg-purple-500/15 text-purple-500',
  database: 'bg-cyan-500/15 text-cyan-500',
  file: 'bg-amber-500/15 text-amber-500',
  edi: 'bg-teal-500/15 text-teal-500',
  connector: 'bg-indigo-500/15 text-indigo-500',
  transform: 'bg-slate-500/15 text-slate-400',
  validate: 'bg-emerald-500/15 text-emerald-500',
  condition: 'bg-orange-500/15 text-orange-500',
  loop: 'bg-pink-500/15 text-pink-500',
  parallel: 'bg-violet-500/15 text-violet-500',
  subworkflow: 'bg-rose-500/15 text-rose-500',
  approval: 'bg-red-500/15 text-red-400',
  wait: 'bg-lime-500/15 text-lime-600',
};

export default function WorkflowDetailPage() {
  const { id } = useParams();
  const [detail, setDetail] = useState<WorkflowDetail | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [environment, setEnvironment] = useState('dev');
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [lastExec, setLastExec] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<WorkflowDetail>(`/workflows/${id}`)
      .then((r) => {
        setDetail(r);
        const init: Record<string, string> = {};
        for (const [k] of Object.entries(r.workflow.definition.inputs ?? {})) init[k] = '';
        setInputs(init);
        const envs = (r.workflow.definition.environments as string[] | undefined) ?? ['dev'];
        setEnvironment(envs[0] ?? 'dev');
      })
      .catch((e) => setError(e.message));
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  async function execute() {
    setRunning(true);
    setError(null);
    try {
      const numeric: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(inputs)) {
        const def = detail?.workflow.definition.inputs?.[k];
        if (def?.type === 'number') numeric[k] = v === '' ? undefined : Number(v);
        else if (def?.type === 'boolean') numeric[k] = v === 'true';
        else if (v !== '') numeric[k] = v;
      }
      const r = await api.post<{ executionId: string }>('/executions', {
        workflowId: id,
        inputs: numeric,
        environment,
      });
      setLastExec(r.executionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  const steps = detail?.workflow.definition.steps ?? [];

  return (
    <Page
      title={detail?.workflow.name ?? 'Workflow'}
      subtitle={detail ? `${detail.workflow.id} · v${detail.workflow.version}` : 'Loading…'}
      actions={
        detail && (
          <Link to="/workflows" className="btn-ghost">
            ← All workflows
          </Link>
        )
      }
    >
      {error && <div className="mb-4 text-sm text-red-500 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <div className="card p-5">
            <h2 className="text-sm font-semibold mb-4">Execution path — {steps.length} steps</h2>
            <ol className="relative border-l border-line ml-3 space-y-5">
              {steps.map((s, idx) => (
                <li key={s.id} className="ml-5 relative">
                  <span className="absolute -left-[27px] top-1 w-4 h-4 rounded-full bg-accent/20 border-2 border-accent" />
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-mono text-ink-faint">#{idx + 1}</span>
                    <span className="font-medium text-sm">{s.name}</span>
                    <span className={`badge ${TYPE_COLORS[s.type] ?? 'bg-surface-overlay text-ink-muted'}`}>{s.type}</span>
                    {s.operation && <span className="text-[11px] font-mono text-ink-faint">{s.operation}</span>}
                  </div>
                  {s.when && <div className="text-[11px] text-ink-muted mt-1">when: <code className="font-mono">{s.when}</code></div>}
                  {s.description && <div className="text-xs text-ink-muted mt-0.5">{s.description}</div>}
                </li>
              ))}
              {steps.length === 0 && <li className="text-sm text-ink-faint">No steps.</li>}
            </ol>
          </div>
        </div>

        <div className="space-y-4">
          <div className="card p-5">
            <h2 className="text-sm font-semibold mb-3">Run workflow</h2>
            <div className="space-y-3">
              <div>
                <label className="label">Environment</label>
                <select className="input" value={environment} onChange={(e) => setEnvironment(e.target.value)}>
                  {['dev', 'qa', 'stage', 'uat', 'prod'].map((env) => (
                    <option key={env}>{env}</option>
                  ))}
                </select>
              </div>
              {Object.entries(detail?.workflow.definition.inputs ?? {}).map(([name, def]) => (
                <div key={name}>
                  <label className="label">
                    {name} {def.required && <span className="text-red-400">*</span>}
                    <span className="normal-case tracking-normal text-ink-faint font-normal ml-1">({def.type})</span>
                  </label>
                  <input
                    className="input"
                    value={inputs[name] ?? ''}
                    onChange={(e) => setInputs({ ...inputs, [name]: e.target.value })}
                    placeholder={def.required ? 'required' : 'optional'}
                  />
                </div>
              ))}
              <button className="btn-primary w-full justify-center" onClick={execute} disabled={running}>
                {running ? 'Starting…' : '▶ Execute'}
              </button>
              {lastExec && (
                <Link to={`/executions/${lastExec}`} className="block text-xs text-accent hover:underline text-center">
                  View execution {lastExec} →
                </Link>
              )}
            </div>
          </div>

          <div className="card p-5">
            <h2 className="text-sm font-semibold mb-2">Definition</h2>
            <pre className="text-[11px] font-mono bg-surface-overlay rounded-lg p-3 overflow-auto max-h-72 text-ink-muted">
              {JSON.stringify(detail?.workflow.definition ?? {}, null, 2)}
            </pre>
          </div>
        </div>
      </div>
    </Page>
  );
}
