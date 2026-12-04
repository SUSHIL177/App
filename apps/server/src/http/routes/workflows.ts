import { Router } from 'express';
import { validateWorkflowFull, type WorkflowDefinition } from '@uap/workflow-schema';
import { getDb, newId } from '../../db/database.js';
import { audit } from '../../security/audit.js';
import { authenticate, requirePermission } from '../middleware.js';
import { canAccessEnvironment } from '../../security/rbac.js';

export const workflowsRouter = Router();
workflowsRouter.use(authenticate);

function knownWorkflowIds(): string[] {
  const db = getDb();
  const rows = db.prepare(`SELECT DISTINCT id FROM workflows`).all() as { id: string }[];
  return rows.map((r) => r.id);
}

workflowsRouter.get('/', requirePermission('workflow:read'), (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT w.id, w.name, w.version, w.enabled, w.created_at, w.updated_at, u.username AS created_by_name,
              (SELECT COUNT(*) FROM executions e WHERE e.workflow_id = w.id) AS execution_count
       FROM workflows w LEFT JOIN users u ON u.id = w.created_by
       GROUP BY w.id, w.version
       ORDER BY w.updated_at DESC`,
    )
    .all();
  res.json({ workflows: rows });
});

/** GET /api/workflows/:id — latest version definition */
workflowsRouter.get('/:id', requirePermission('workflow:read'), (req, res) => {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM workflows WHERE id = ? ORDER BY version DESC, updated_at DESC LIMIT 1`)
    .get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json({
    workflow: {
      id: row.id,
      name: row.name,
      version: row.version,
      enabled: row.enabled,
      definition: JSON.parse(row.definition_json as string),
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
  });
});

/** POST /api/workflows — create or version a workflow (validated) */
workflowsRouter.post('/', requirePermission('workflow:write'), (req, res) => {
  const user = req.user!;
  const definition = req.body as WorkflowDefinition;

  const structural = validateWorkflowFull(definition, knownWorkflowIds());
  if (!structural.valid) {
    res.status(400).json({ error: 'Workflow validation failed', issues: structural.issues });
    return;
  }

  const envs = definition.environments ?? ['dev'];
  const restricted = envs.filter((e) => !canAccessEnvironment(user.role, e));
  if (restricted.length > 0) {
    res.status(403).json({ error: `Role cannot author workflows for environments: ${restricted.join(', ')}` });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare(`SELECT version FROM workflows WHERE id = ? ORDER BY updated_at DESC LIMIT 1`)
    .get(definition.id) as { version: string } | undefined;

  const id = definition.id;
  try {
    db.prepare(
      `INSERT INTO workflows (id, name, version, definition_json, created_by) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, definition.name, definition.version, JSON.stringify(definition), user.id);
  } catch (err) {
    // version conflict → auto-bump patch if same id
    if (String(err).includes('UNIQUE')) {
      const [maj, min, pat] = (existing?.version ?? '0.0.0').split('.').map(Number);
      const newVersion = `${maj}.${min}.${(pat ?? 0) + 1}`;
      db.prepare(
        `INSERT INTO workflows (id, name, version, definition_json, created_by) VALUES (?, ?, ?, ?, ?)`,
      ).run(id, definition.name, newVersion, JSON.stringify({ ...definition, version: newVersion }), user.id);
      audit({ userId: user.id, actor: user.username, action: 'workflow_versioned', resourceType: 'workflow', resourceId: id, detail: { version: newVersion }, ip: req.ip });
      res.status(201).json({ id, version: newVersion });
      return;
    }
    throw err;
  }
  audit({ userId: user.id, actor: user.username, action: 'workflow_created', resourceType: 'workflow', resourceId: id, detail: { version: definition.version }, ip: req.ip });
  res.status(201).json({ id, version: definition.version });
});

/** POST /api/workflows/validate — dry validation without saving */
workflowsRouter.post('/validate', requirePermission('workflow:read'), (req, res) => {
  const result = validateWorkflowFull(req.body, knownWorkflowIds());
  res.json(result);
});

workflowsRouter.delete('/:id', requirePermission('workflow:write'), (req, res) => {
  const user = req.user!;
  const db = getDb();
  db.prepare(`DELETE FROM workflows WHERE id = ?`).run(req.params.id);
  audit({ userId: user.id, actor: user.username, action: 'workflow_deleted', resourceType: 'workflow', resourceId: req.params.id, ip: req.ip });
  res.json({ ok: true });
});
