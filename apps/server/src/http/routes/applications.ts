import { Router } from 'express';
import { getDb, newId } from '../../db/database.js';
import { audit } from '../../security/audit.js';
import { sealSecret } from '../../security/crypto.js';
import { authenticate, requirePermission } from '../middleware.js';
import { canAccessEnvironment } from '../../security/rbac.js';

export const applicationsRouter = Router();
applicationsRouter.use(authenticate);

/** GET /api/applications — list registry */
applicationsRouter.get('/', requirePermission('app:read'), (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, name, type, base_url, environment, connector_type, config_json, security_class, status, created_at, updated_at
       FROM applications ORDER BY name`,
    )
    .all() as Record<string, unknown>[];
  const apps = rows.map((r) => ({ ...r, config: JSON.parse(String(r.config_json ?? '{}')), config_json: undefined }));
  res.json({ applications: apps });
});

applicationsRouter.get('/:id', requirePermission('app:read'), (req, res) => {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM applications WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const credNames = db
    .prepare(`SELECT name, kind FROM credentials WHERE application_id = ?`)
    .all(req.params.id) as { name: string; kind: string }[];
  res.json({
    application: { ...row, config: JSON.parse(String(row.config_json ?? '{}')), config_json: undefined },
    // Never return secret values — only metadata
    credentials: credNames,
  });
});

/** POST /api/applications — register a new business application */
applicationsRouter.post('/', requirePermission('app:write'), (req, res) => {
  const user = req.user!;
  const body = req.body as {
    name?: string;
    type?: string;
    baseUrl?: string;
    environment?: string;
    connectorType?: string;
    config?: Record<string, unknown>;
    securityClass?: string;
  };
  if (!body.name || !body.type) {
    res.status(400).json({ error: 'name and type required' });
    return;
  }
  if (body.environment && !canAccessEnvironment(user.role, body.environment)) {
    res.status(403).json({ error: 'Role cannot manage production applications' });
    return;
  }
  const db = getDb();
  const id = newId('app');
  db.prepare(
    `INSERT INTO applications (id, name, type, base_url, environment, connector_type, config_json, security_class, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'configured', ?)`,
  ).run(
    id,
    body.name,
    body.type,
    body.baseUrl ?? null,
    body.environment ?? 'dev',
    body.connectorType ?? null,
    JSON.stringify(body.config ?? {}),
    body.securityClass ?? 'internal',
    user.id,
  );
  audit({ userId: user.id, actor: user.username, action: 'application_created', resourceType: 'application', resourceId: id, environment: body.environment ?? 'dev', detail: { name: body.name }, ip: req.ip });
  res.status(201).json({ id });
});

applicationsRouter.put('/:id', requirePermission('app:write'), (req, res) => {
  const user = req.user!;
  const db = getDb();
  const existing = db.prepare(`SELECT * FROM applications WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const body = req.body as Record<string, unknown>;
  const env = String(body.environment ?? existing.environment);
  if (!canAccessEnvironment(user.role, env)) {
    res.status(403).json({ error: 'Role cannot manage production applications' });
    return;
  }
  db.prepare(
    `UPDATE applications SET name = ?, base_url = ?, environment = ?, config_json = ?, security_class = ?, status = 'configured',
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
  ).run(
    String(body.name ?? existing.name),
    (body.baseUrl as string) ?? (existing.base_url as string) ?? null,
    env,
    body.config ? JSON.stringify(body.config) : (existing.config_json as string),
    String(body.securityClass ?? existing.security_class),
    req.params.id,
  );
  audit({ userId: user.id, actor: user.username, action: 'application_updated', resourceType: 'application', resourceId: req.params.id, environment: env, ip: req.ip });
  res.json({ ok: true });
});

applicationsRouter.delete('/:id', requirePermission('app:write'), (req, res) => {
  const user = req.user!;
  const db = getDb();
  db.prepare(`DELETE FROM applications WHERE id = ?`).run(req.params.id);
  audit({ userId: user.id, actor: user.username, action: 'application_deleted', resourceType: 'application', resourceId: req.params.id, ip: req.ip });
  res.json({ ok: true });
});

/** POST /api/applications/:id/credentials — store encrypted credential in vault */
applicationsRouter.post('/:id/credentials', requirePermission('vault:write'), (req, res) => {
  const user = req.user!;
  const { name, kind, value } = req.body as { name?: string; kind?: string; value?: string };
  if (!name || !kind || !value) {
    res.status(400).json({ error: 'name, kind, value required' });
    return;
  }
  const db = getDb();
  const app = db.prepare(`SELECT id, environment FROM applications WHERE id = ?`).get(req.params.id) as { id: string; environment: string } | undefined;
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }
  if (!canAccessEnvironment(user.role, app.environment)) {
    res.status(403).json({ error: 'Role cannot manage production credentials' });
    return;
  }
  const sealed = sealSecret(value);
  const id = newId('cred');
  db.prepare(
    `INSERT INTO credentials (id, application_id, name, kind, ciphertext, iv, auth_tag, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(application_id, name) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, auth_tag = excluded.auth_tag`,
  ).run(id, req.params.id, name, kind, sealed.ciphertext, sealed.iv, sealed.authTag, user.id);
  audit({ userId: user.id, actor: user.username, action: 'credential_stored', resourceType: 'credential', resourceId: name, detail: { applicationId: req.params.id, kind }, ip: req.ip });
  res.status(201).json({ ok: true, name });
});

applicationsRouter.get('/:id/credentials', requirePermission('vault:read'), (req, res) => {
  const db = getDb();
  const rows = db.prepare(`SELECT name, kind, created_at FROM credentials WHERE application_id = ?`).all(req.params.id);
  res.json({ credentials: rows });
});

/** POST /api/applications/:id/test — connectivity probe (no secret values returned) */
applicationsRouter.post('/:id/test', requirePermission('app:read'), async (req, res) => {
  const db = getDb();
  const app = db.prepare(`SELECT * FROM applications WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
  if (!app) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const baseUrl = app.base_url as string | null;
  if (!baseUrl || !/^https?:\/\//.test(baseUrl)) {
    res.json({ ok: false, message: 'No HTTP base URL configured (browser/database/file apps are tested at execution time)' });
    return;
  }
  try {
    const allowlist = (process.env.UAP_EGRESS_ALLOWLIST ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (allowlist.length > 0) {
      const host = new URL(baseUrl).hostname;
      if (!allowlist.some((a) => host === a || host.endsWith(`.${a}`))) {
        res.json({ ok: false, message: `Host ${host} not in egress allowlist` });
        return;
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(baseUrl, { method: 'HEAD', signal: ctrl.signal, redirect: 'manual' });
      res.json({ ok: r.status < 500, status: r.status, message: `HTTP ${r.status}` });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    res.json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});
