import { useEffect, useState } from 'react';
import { api } from '../api';
import { Page } from '../App';

interface Meta {
  adapters: { type: string; operations: string[] }[];
  roles: Record<string, string[]>;
  environments: string[];
  egressAllowlistConfigured: boolean;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: string;
  disabled: number;
}

export default function SettingsPage() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [newUser, setNewUser] = useState({ username: '', password: '', role: 'viewer', displayName: '' });
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get<Meta>('/meta').then(setMeta).catch((e) => setError(e.message));
    api
      .get<{ users: UserRow[] }>('/auth/users')
      .then((r) => setUsers(r.users))
      .catch(() => {
        /* non-admin cannot list users */
      });
  }, []);

  async function createUser() {
    setError(null);
    try {
      await api.post('/auth/users', newUser);
      setNewUser({ username: '', password: '', role: 'viewer', displayName: '' });
      const r = await api.get<{ users: UserRow[] }>('/auth/users');
      setUsers(r.users);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <Page title="Settings" subtitle="Platform capabilities, roles, and user administration">
      {error && <div className="mb-4 text-sm text-red-500 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="card p-5">
          <h2 className="text-sm font-semibold mb-3">Registered automation adapters</h2>
          <p className="text-xs text-ink-muted mb-3">
            The orchestration engine only talks to this registry — new technologies plug in without engine changes.
          </p>
          <div className="space-y-3">
            {meta?.adapters.map((a) => (
              <div key={a.type} className="bg-surface-overlay rounded-lg p-3">
                <div className="text-sm font-medium capitalize mb-1">{a.type}</div>
                <div className="flex flex-wrap gap-1">
                  {a.operations.map((op) => (
                    <code key={op} className="text-[10px] font-mono bg-surface-raised border border-line rounded px-1.5 py-0.5 text-ink-muted">
                      {op}
                    </code>
                  ))}
                </div>
              </div>
            ))}
            {!meta && <div className="text-sm text-ink-faint">Loading…</div>}
          </div>
        </div>

        <div className="space-y-6">
          <div className="card p-5">
            <h2 className="text-sm font-semibold mb-3">Security posture</h2>
            <ul className="text-xs space-y-2 text-ink-muted">
              <li>• Credential vault: AES-256-GCM, key from <code className="font-mono">UAP_VAULT_KEY</code></li>
              <li>• Passwords: scrypt with per-user salt</li>
              <li>• Sessions: SHA-256-hashed bearer tokens, server-side expiry</li>
              <li>• Egress allowlist: {meta?.egressAllowlistConfigured ? 'configured ✓' : 'open (set UAP_EGRESS_ALLOWLIST for production)'}</li>
              <li>• External AI/LLM calls: none — all processing is local</li>
              <li>• Audit log: append-only, covers create/update/execute/approve/deny</li>
            </ul>
          </div>

          <div className="card p-5">
            <h2 className="text-sm font-semibold mb-3">Roles & permissions</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-left text-ink-faint border-b border-line">
                    <th className="py-1.5 pr-3 font-semibold">Role</th>
                    <th className="py-1.5 font-semibold">Key permissions</th>
                  </tr>
                </thead>
                <tbody>
                  {meta &&
                    Object.entries(meta.roles).map(([role, perms]) => (
                      <tr key={role} className="border-b border-line last:border-0">
                        <td className="py-1.5 pr-3 font-medium capitalize whitespace-nowrap">{role.replace('_', ' ')}</td>
                        <td className="py-1.5 text-ink-muted">{perms.slice(0, 6).join(', ')}{perms.length > 6 ? ` +${perms.length - 6} more` : ''}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="card p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold mb-3">User administration</h2>
          {users.length > 0 && (
            <table className="w-full text-sm mb-4">
              <thead>
                <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-faint">
                  <th className="py-2 font-semibold">Username</th>
                  <th className="py-2 font-semibold">Display name</th>
                  <th className="py-2 font-semibold">Role</th>
                  <th className="py-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="border-b border-line last:border-0">
                    <td className="py-2 font-medium">{u.username}</td>
                    <td className="py-2 text-ink-muted">{u.display_name}</td>
                    <td className="py-2 capitalize">{u.role.replace('_', ' ')}</td>
                    <td className="py-2">
                      <span className={`badge ${u.disabled ? 'bg-red-500/15 text-red-500' : 'bg-emerald-500/15 text-emerald-500'}`}>
                        {u.disabled ? 'disabled' : 'active'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="grid md:grid-cols-5 gap-3 items-end">
            <div>
              <label className="label">Username</label>
              <input className="input" value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} />
            </div>
            <div>
              <label className="label">Display name</label>
              <input className="input" value={newUser.displayName} onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })} />
            </div>
            <div>
              <label className="label">Password</label>
              <input className="input" type="password" value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} />
            </div>
            <div>
              <label className="label">Role</label>
              <select className="input" value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
                {['viewer', 'business_user', 'approver', 'engineer', 'architect', 'admin'].map((r) => (
                  <option key={r} value={r}>
                    {r.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </div>
            <button className="btn-primary justify-center" onClick={createUser}>
              {saved ? '✓ Created' : 'Create user'}
            </button>
          </div>
        </div>
      </div>
    </Page>
  );
}
