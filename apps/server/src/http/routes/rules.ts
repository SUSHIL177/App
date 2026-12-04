import { Router } from 'express';
import { evaluateCondition } from '../../engine/expression.js';
import { reconcile, runValidationRules, type FieldMapping } from '../../rules/engine.js';
import { getDb, newId } from '../../db/database.js';
import { audit } from '../../security/audit.js';
import { authenticate, requirePermission } from '../middleware.js';

export const rulesRouter = Router();
rulesRouter.use(authenticate);

rulesRouter.get('/', requirePermission('rule:read'), (_req, res) => {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM rules ORDER BY updated_at DESC`).all() as Record<string, unknown>[];
  res.json({
    rules: rows.map((r) => ({ ...r, definition: JSON.parse(r.definition_json as string), definition_json: undefined })),
  });
});

rulesRouter.post('/', requirePermission('rule:write'), (req, res) => {
  const user = req.user!;
  const { id, name, description, definition } = req.body as {
    id?: string;
    name?: string;
    description?: string;
    definition?: unknown;
  };
  if (!name || !definition) {
    res.status(400).json({ error: 'name and definition required' });
    return;
  }
  const db = getDb();
  const ruleId = id ?? newId('rule');
  db.prepare(
    `INSERT INTO rules (id, name, description, definition_json, created_by) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
       definition_json = excluded.definition_json, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).run(ruleId, name, description ?? null, JSON.stringify(definition), user.id);
  audit({ userId: user.id, actor: user.username, action: 'rule_saved', resourceType: 'rule', resourceId: ruleId, ip: req.ip });
  res.status(201).json({ id: ruleId });
});

rulesRouter.delete('/:id', requirePermission('rule:write'), (req, res) => {
  const db = getDb();
  db.prepare(`DELETE FROM rules WHERE id = ?`).run(req.params.id);
  res.json({ ok: true });
});

/** POST /api/rules/evaluate — evaluate a rule definition against a context */
rulesRouter.post('/evaluate', requirePermission('rule:read'), (req, res) => {
  const { rules, context, mappings, source, target } = req.body as {
    rules?: { id: string; expression: string; message?: string; severity?: 'error' | 'warning' }[];
    context?: Record<string, unknown>;
    mappings?: FieldMapping[];
    source?: Record<string, unknown>;
    target?: Record<string, unknown>;
  };

  const results: unknown[] = [];
  if (rules?.length && context) {
    results.push(...runValidationRules(rules, context));
  }
  if (mappings?.length && source && target) {
    results.push({ type: 'reconciliation', ...reconcile(source, target, mappings) });
  }
  if (!rules?.length && !mappings?.length) {
    // Single expression test
    const expression = (req.body as { expression?: string }).expression;
    if (expression && context) {
      try {
        results.push({ expression, passed: evaluateCondition(expression, context) });
      } catch (err) {
        results.push({ expression, passed: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  res.json({ results });
});
