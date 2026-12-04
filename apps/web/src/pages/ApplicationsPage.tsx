import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { Page } from '../App';

interface Application {
  id: string;
  name: string;
  type: string;
  base_url: string | null;
  environment: string;
  connector_type: string | null;
  security_class: string;
  status: string;
  config?: Record<string, unknown>;
}

const EMPTY_FORM = {
  name: '',
  type: 'api',
  baseUrl: '',
  environment: 'dev',
  connectorType: 'rest',
  securityClass: 'internal',
  authType: 'none',
};

export default function ApplicationsPage() {
  const [apps, setApps] = useState<Application[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [credApp, setCredApp] = useState<Application | null>(null);
  const [cred, setCred] = useState({ name: 'apiKey', kind: 'api_key', value: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.get<{ applications: Application[] }>('/applications').then((r) => setApps(r.applications));
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);

  async function createApp(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/applications', {
        name: form.name,
        type: form.type,
        baseUrl: form.baseUrl || undefined,
        environment: form.environment,
        connectorType: form.connectorType,
        securityClass: form.securityClass,
        config: { authType: form.authType },
      });
      setShowForm(false);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveCredential(e: FormEvent) {
    e.preventDefault();
    if (!credApp) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/applications/${credApp.id}/credentials`, cred);
      setCredApp(null);
      setCred({ name: 'apiKey', kind: 'api_key', value: '' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function testApp(app: Application) {
    try {
      const r = await api.post<{ ok: boolean; message: string }>(`/applications/${app.id}/test`);
      alert(`${app.name}: ${r.ok ? 'OK' : 'Failed'} — ${r.message}`);
    } catch (err) {
      alert(String(err));
    }
  }

  async function removeApp(app: Application) {
    if (!confirm(`Delete application "${app.name}"? Its credentials are removed too.`)) return;
    await api.del(`/applications/${app.id}`);
    await load();
  }

  return (
    <Page
      title="Applications"
      subtitle="Central registry of every business application the platform automates"
      actions={
        <button className="btn-primary" onClick={() => setShowForm((s) => !s)}>
          {showForm ? 'Cancel' : '+ Register application'}
        </button>
      }
    >
      {error && <div className="mb-4 text-sm text-red-500 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}

      {showForm && (
        <form onSubmit={createApp} className="card p-5 mb-6 grid md:grid-cols-3 gap-4">
          <div>
            <label className="label">Name *</label>
            <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder="Shopify Prod" />
          </div>
          <div>
            <label className="label">Type *</label>
            <select className="input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {['api', 'browser', 'database', 'file', 'edi', 'connector', 'custom'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Environment</label>
            <select className="input" value={form.environment} onChange={(e) => setForm({ ...form, environment: e.target.value })}>
              {['dev', 'qa', 'stage', 'uat', 'prod'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="label">Base URL</label>
            <input className="input" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.example.com" />
          </div>
          <div>
            <label className="label">Auth type</label>
            <select className="input" value={form.authType} onChange={(e) => setForm({ ...form, authType: e.target.value })}>
              {['none', 'bearer', 'api_key', 'basic'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Security classification</label>
            <select className="input" value={form.securityClass} onChange={(e) => setForm({ ...form, securityClass: e.target.value })}>
              {['public', 'internal', 'confidential', 'restricted'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button className="btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Create application'}
            </button>
          </div>
        </form>
      )}

      {credApp && (
        <form onSubmit={saveCredential} className="card p-5 mb-6 border-accent/40">
          <h3 className="text-sm font-semibold mb-3">Store encrypted credential — {credApp.name}</h3>
          <div className="grid md:grid-cols-4 gap-4">
            <div>
              <label className="label">Credential name</label>
              <input className="input" value={cred.name} onChange={(e) => setCred({ ...cred, name: e.target.value })} />
            </div>
            <div>
              <label className="label">Kind</label>
              <select className="input" value={cred.kind} onChange={(e) => setCred({ ...cred, kind: e.target.value })}>
                {['api_key', 'bearer', 'basic', 'oauth_client', 'db_password', 'cookie', 'custom'].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Secret value</label>
              <input className="input" type="password" value={cred.value} onChange={(e) => setCred({ ...cred, value: e.target.value })} required />
            </div>
            <div className="flex items-end gap-2">
              <button className="btn-primary" disabled={busy}>Seal into vault</button>
              <button type="button" className="btn-ghost" onClick={() => setCredApp(null)}>Cancel</button>
            </div>
          </div>
          <p className="text-[11px] text-ink-faint mt-2">AES-256-GCM encrypted at rest. Values are never returned by the API or written to logs.</p>
        </form>
      )}

      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
        {apps.map((app) => (
          <div key={app.id} className="card p-5 flex flex-col gap-3">
            <div className="flex items-start justify-between">
              <div>
                <div className="font-semibold text-sm">{app.name}</div>
                <div className="text-xs text-ink-faint mt-0.5">{app.base_url ?? '—'}</div>
              </div>
              <span
                className={`badge ${
                  app.status === 'connected' || app.status === 'configured'
                    ? 'bg-emerald-500/15 text-emerald-500'
                    : 'bg-amber-500/15 text-amber-500'
                }`}
              >
                {app.status}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <span className="badge bg-surface-overlay text-ink-muted">{app.type}</span>
              <span className="badge bg-surface-overlay text-ink-muted">{app.environment}</span>
              <span className="badge bg-surface-overlay text-ink-muted">{app.security_class}</span>
            </div>
            <div className="flex gap-2 mt-auto pt-2">
              <button className="btn-ghost text-xs flex-1 justify-center" onClick={() => testApp(app)}>
                Test
              </button>
              <button className="btn-ghost text-xs flex-1 justify-center" onClick={() => setCredApp(app)}>
                Credentials
              </button>
              <button className="btn-ghost text-xs text-red-500 hover:text-red-600" onClick={() => removeApp(app)}>
                Delete
              </button>
            </div>
          </div>
        ))}
        {apps.length === 0 && (
          <div className="card p-8 text-center text-sm text-ink-faint md:col-span-2 xl:col-span-3">
            No applications registered yet. Register your first business application to start building workflows against it.
          </div>
        )}
      </div>
    </Page>
  );
}
