import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../../db/database.js';
import { authenticate, requirePermission } from '../middleware.js';
import { audit, listAudit } from '../../security/audit.js';
import { defaultRegistry } from '../../adapters/registry.js';
import { config } from '../../config.js';
import { ROLE_PERMISSIONS } from '../../security/rbac.js';

export const systemRouter = Router();

systemRouter.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'uap-server', time: new Date().toISOString() });
});

systemRouter.get('/meta', (_req, res) => {
  res.json({
    adapters: defaultRegistry.list(),
    roles: ROLE_PERMISSIONS,
    environments: ['dev', 'qa', 'stage', 'uat', 'prod'],
    egressAllowlistConfigured: config.egressAllowlist.length > 0,
  });
});

// --- Security & audit --------------------------------------------------------

export const securityRouter = Router();
securityRouter.use(authenticate);

securityRouter.get('/audit', requirePermission('audit:read'), (req, res) => {
  const limit = Math.min(Number(req.query.limit ?? 200), 1000);
  const offset = Number(req.query.offset ?? 0);
  res.json({ entries: listAudit(limit, offset) });
});

securityRouter.get('/emergency-stop', requirePermission('settings:read'), (_req, res) => {
  const db = getDb();
  const row = db.prepare(`SELECT value FROM settings WHERE key = 'emergency_stop'`).get() as { value: string } | undefined;
  res.json({ engaged: row?.value === 'true' });
});

securityRouter.post('/emergency-stop', requirePermission('security:write'), (req, res) => {
  const user = req.user!;
  const engage = Boolean((req.body as { engage?: boolean }).engage);
  const db = getDb();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('emergency_stop', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(engage ? 'true' : 'false');
  audit({ userId: user.id, actor: user.username, action: engage ? 'emergency_stop_engaged' : 'emergency_stop_released', resourceType: 'settings', ip: req.ip });
  res.json({ engaged: engage });
});

// --- Reports -----------------------------------------------------------------

export const reportsRouter = Router();
reportsRouter.use(authenticate);

reportsRouter.get('/', requirePermission('report:read'), (_req, res) => {
  const dir = config.reportsDir;
  if (!fs.existsSync(dir)) {
    res.json({ reports: [] });
    return;
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const p = path.join(dir, f);
      try {
        const report = JSON.parse(fs.readFileSync(p, 'utf8'));
        return {
          executionId: report.execution?.id,
          workflow: report.workflow?.name,
          status: report.execution?.status,
          environment: report.execution?.environment,
          generatedAt: report.generatedAt,
          summary: report.summary,
          jsonPath: p,
          htmlPath: p.replace(/\.json$/, '.html'),
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => String(b!.generatedAt).localeCompare(String(a!.generatedAt)));
  res.json({ reports: files });
});

reportsRouter.get('/:executionId', requirePermission('report:read'), (req, res) => {
  const p = path.join(config.reportsDir, `${req.params.executionId}.json`);
  if (!fs.existsSync(p)) {
    res.status(404).json({ error: 'Report not found — generate it first' });
    return;
  }
  res.type('json').send(fs.readFileSync(p, 'utf8'));
});

reportsRouter.get('/:executionId/html', requirePermission('report:read'), (req, res) => {
  const p = path.join(config.reportsDir, `${req.params.executionId}.html`);
  if (!fs.existsSync(p)) {
    res.status(404).json({ error: 'Report not found — generate it first' });
    return;
  }
  res.type('html').send(fs.readFileSync(p, 'utf8'));
});
