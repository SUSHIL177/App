import { Router } from 'express';
import type { WorkflowDefinition } from '@uap/workflow-schema';
import { getDb, newId } from '../../db/database.js';
import { audit } from '../../security/audit.js';
import { authenticate, requirePermission } from '../middleware.js';
import { canAccessEnvironment, hasPermission, type Role } from '../../security/rbac.js';
import { ExecutionEngine, generateCorrelationId } from '../../engine/executor.js';
import { generateReport } from '../../reports/html.js';
import { logger } from '../../logger.js';

export const engine = new ExecutionEngine();

export const executionsRouter = Router();
executionsRouter.use(authenticate);

/** POST /api/executions — trigger a workflow run (manual / API-triggered) */
executionsRouter.post('/', requirePermission('workflow:execute'), (req, res) => {
  const user = req.user!;
  const { workflowId, inputs = {}, environment, correlationId, businessKey, resume } = req.body as {
    workflowId?: string;
    inputs?: Record<string, unknown>;
    environment?: string;
    correlationId?: string;
    businessKey?: string;
    resume?: boolean;
  };
  if (!workflowId) {
    res.status(400).json({ error: 'workflowId required' });
    return;
  }

  const db = getDb();
  const wfRow = db
    .prepare(`SELECT * FROM workflows WHERE id = ? AND enabled = 1 ORDER BY updated_at DESC LIMIT 1`)
    .get(workflowId) as Record<string, unknown> | undefined;
  if (!wfRow) {
    res.status(404).json({ error: 'Workflow not found or disabled' });
    return;
  }

  const definition = JSON.parse(wfRow.definition_json as string) as WorkflowDefinition;
  const env = environment ?? definition.environments?.[0] ?? 'dev';

  if (!canAccessEnvironment(user.role, env)) {
    res.status(403).json({ error: `Role ${user.role} cannot execute in ${env}` });
    return;
  }

  // Required input check
  const missing = Object.entries(definition.inputs ?? {})
    .filter(([k, v]) => v.required && (inputs[k] === undefined || inputs[k] === null || inputs[k] === ''))
    .map(([k]) => k);
  if (missing.length > 0) {
    res.status(400).json({ error: 'Missing required inputs', missing });
    return;
  }

  // High-risk + prod gating: architect/admin must explicitly request
  const risk = definition.execution?.riskLevel ?? 'low';
  if (env === 'prod' && (risk === 'high' || definition.execution?.requiresApproval)) {
    if (user.role !== 'admin' && user.role !== 'architect') {
      res.status(403).json({ error: 'High-risk production execution requires admin/architect role' });
      return;
    }
  }

  const executionId = newId('exec');
  const corId = correlationId ?? generateCorrelationId(businessKey);
  db.prepare(
    `INSERT INTO executions (id, workflow_id, workflow_version, status, environment, correlation_id, business_key, inputs_json, created_by)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
  ).run(executionId, definition.id, definition.version, env, corId, businessKey ?? null, JSON.stringify(inputs), user.id);

  audit({
    userId: user.id,
    actor: user.username,
    action: resume ? 'execution_resumed' : 'execution_started',
    resourceType: 'execution',
    resourceId: executionId,
    environment: env,
    detail: { workflowId, correlationId: corId },
    ip: req.ip,
  });

  // Run async — engine is independent of the GUI
  void engine
    .run({
      executionId,
      workflow: definition,
      inputs,
      environment: env,
      actor: user.username,
      role: user.role,
      correlationId: corId,
      resume: resume === true,
    })
    .catch((err) => logger.error('execution crash', { executionId, error: String(err) }));

  res.status(202).json({ executionId, correlationId: corId, status: 'pending' });
});

/** GET /api/executions — history with filters */
executionsRouter.get('/', requirePermission('execution:read'), (req, res) => {
  const { status, workflowId, environment, from, to, limit = '50', offset = '0' } = req.query as Record<string, string>;
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (workflowId) {
    clauses.push('workflow_id = ?');
    params.push(workflowId);
  }
  if (environment) {
    clauses.push('environment = ?');
    params.push(environment);
  }
  if (from) {
    clauses.push('created_at >= ?');
    params.push(from);
  }
  if (to) {
    clauses.push('created_at <= ?');
    params.push(to);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, workflow_id, workflow_version, status, environment, correlation_id, business_key,
              started_at, finished_at, created_at, created_by, error_json
       FROM executions ${where}
       ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, Math.min(Number(limit), 200), Number(offset));
  const total = (db.prepare(`SELECT COUNT(*) AS c FROM executions ${where}`).get(...params) as { c: number }).c;
  res.json({ executions: rows, total });
});

/** GET /api/executions/:id — live detail with step timeline */
executionsRouter.get('/:id', requirePermission('execution:read'), (req, res) => {
  const db = getDb();
  const exec = db.prepare(`SELECT * FROM executions WHERE id = ?`).get(req.params.id!) as Record<string, unknown> | undefined;
  if (!exec) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const steps = db
    .prepare(`SELECT * FROM step_runs WHERE execution_id = ? ORDER BY started_at ASC, attempt ASC`)
    .all(req.params.id!);
  const approvals = db.prepare(`SELECT * FROM approvals WHERE execution_id = ?`).all(req.params.id!);
  const workflowName =
    (db.prepare(`SELECT name FROM workflows WHERE id = ? LIMIT 1`).get(exec.workflow_id) as { name: string } | undefined)?.name ??
    String(exec.workflow_id);

  res.json({
    execution: { ...exec, context_json: undefined, state_json: undefined },
    workflowName,
    steps,
    approvals,
    running: engine.isRunning(req.params.id!),
  });
});

/** GET /api/executions/:id/context — run context for debugging (masked by logger on writes) */
executionsRouter.get('/:id/context', requirePermission('execution:read'), (req, res) => {
  const db = getDb();
  const exec = db.prepare(`SELECT context_json FROM executions WHERE id = ?`).get(req.params.id!) as
    | { context_json: string }
    | undefined;
  if (!exec) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json({ context: JSON.parse(exec.context_json) });
});

/** POST /api/executions/:id/cancel */
executionsRouter.post('/:id/cancel', requirePermission('execution:cancel'), (req, res) => {
  const user = req.user!;
  const db = getDb();
  const exec = db.prepare(`SELECT status FROM executions WHERE id = ?`).get(req.params.id!) as { status: string } | undefined;
  if (!exec) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  if (!['pending', 'running', 'waiting_approval', 'waiting_async'].includes(exec.status)) {
    res.status(409).json({ error: `Cannot cancel execution in status ${exec.status}` });
    return;
  }
  engine.cancel(req.params.id!);
  db.prepare(
    `UPDATE executions SET status = 'cancelled', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
  ).run(req.params.id!);
  audit({ userId: user.id, actor: user.username, action: 'execution_cancelled', resourceType: 'execution', resourceId: req.params.id!, ip: req.ip });
  res.json({ ok: true });
});

/** POST /api/executions/:id/approve — approver decides pending approval step */
executionsRouter.post('/:id/approve', requirePermission('execution:approve'), (req, res) => {
  const user = req.user!;
  const { decision, comment, approvalId } = req.body as { decision?: 'approved' | 'rejected'; comment?: string; approvalId?: string };
  if (decision !== 'approved' && decision !== 'rejected') {
    res.status(400).json({ error: 'decision must be approved or rejected' });
    return;
  }
  const db = getDb();
  const approval = approvalId
    ? (db.prepare(`SELECT * FROM approvals WHERE id = ? AND execution_id = ?`).get(approvalId, req.params.id!) as Record<string, unknown> | undefined)
    : (db
        .prepare(`SELECT * FROM approvals WHERE execution_id = ? AND status = 'pending' ORDER BY requested_at ASC LIMIT 1`)
        .get(req.params.id!) as Record<string, unknown> | undefined);
  if (!approval) {
    res.status(404).json({ error: 'No pending approval found' });
    return;
  }
  if (decision === 'approved' && !hasPermission(user.role, 'execution:approve')) {
    res.status(403).json({ error: 'Requires approver role' });
    return;
  }

  db.prepare(`UPDATE approvals SET status = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), decided_by = ?, comment = ? WHERE id = ?`).run(
    decision,
    user.id,
    comment ?? null,
    approval.id as string,
  );
  audit({ userId: user.id, actor: user.username, action: `approval_${decision}`, resourceType: 'approval', resourceId: approval.id as string, detail: { comment }, ip: req.ip });

  if (decision === 'rejected') {
    db.prepare(
      `UPDATE executions SET status = 'failed', error_json = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    ).run(JSON.stringify({ message: 'Approval rejected', classification: 'business_rule' }), req.params.id!);
    res.json({ ok: true, resumed: false });
    return;
  }

  // Approved → resume execution, skipping completed steps
  const execRow = db.prepare(`SELECT * FROM executions WHERE id = ?`).get(req.params.id!) as Record<string, unknown>;
  const definition = JSON.parse(
    (db.prepare(`SELECT definition_json FROM workflows WHERE id = ? ORDER BY updated_at DESC LIMIT 1`).get(execRow.workflow_id) as { definition_json: string })
      .definition_json,
  ) as WorkflowDefinition;

  db.prepare(`UPDATE executions SET status = 'running' WHERE id = ?`).run(req.params.id!);
  void engine.run({
    executionId: req.params.id!,
    workflow: definition,
    inputs: JSON.parse(execRow.inputs_json as string),
    environment: String(execRow.environment),
    actor: user.username,
    role: user.role,
    correlationId: (execRow.correlation_id as string) ?? undefined,
    resume: true,
  });

  res.json({ ok: true, resumed: true });
});

/** POST /api/executions/:id/recover — safe recovery of a failed execution */
executionsRouter.post('/:id/recover', requirePermission('execution:cancel'), (req, res) => {
  const user = req.user!;
  const db = getDb();
  const exec = db.prepare(`SELECT * FROM executions WHERE id = ?`).get(req.params.id!) as Record<string, unknown> | undefined;
  if (!exec) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  if (exec.status !== 'failed' && exec.status !== 'stopped') {
    res.status(409).json({ error: 'Only failed/stopped executions can be recovered' });
    return;
  }
  if (!canAccessEnvironment(user.role, String(exec.environment))) {
    res.status(403).json({ error: 'Environment not permitted' });
    return;
  }

  // Duplicate-transaction protection: refuse if a non-idempotent step already succeeded
  const nonIdem = db
    .prepare(
      `SELECT sr.step_id FROM step_runs sr
       JOIN workflows w ON w.id = ?
       WHERE sr.execution_id = ? AND sr.status = 'succeeded'`,
    )
    .all(exec.workflow_id, req.params.id!) as { step_id: string }[];
  const definition = JSON.parse(
    (db.prepare(`SELECT definition_json FROM workflows WHERE id = ? ORDER BY updated_at DESC LIMIT 1`).get(exec.workflow_id) as { definition_json: string })
      .definition_json,
  ) as WorkflowDefinition;
  const nonIdempotentIds = new Set(
    definition.steps.filter((s) => s.idempotency === 'non-idempotent').map((s) => s.id),
  );
  const risky = nonIdem.filter((r) => nonIdempotentIds.has(r.step_id));
  if (risky.length > 0 && req.body?.force !== true) {
    res.status(409).json({
      error: 'Recovery would re-run non-idempotent steps that already succeeded',
      blockedSteps: risky.map((r) => r.step_id),
      hint: 'Verify business state first, then retry with { "force": true } if safe',
    });
    return;
  }

  db.prepare(`UPDATE executions SET status = 'pending', error_json = NULL WHERE id = ?`).run(req.params.id!);
  audit({ userId: user.id, actor: user.username, action: 'execution_recovered', resourceType: 'execution', resourceId: req.params.id!, ip: req.ip });
  void engine.run({
    executionId: req.params.id!,
    workflow: definition,
    inputs: JSON.parse(exec.inputs_json as string),
    environment: String(exec.environment),
    actor: user.username,
    role: user.role,
    correlationId: (exec.correlation_id as string) ?? undefined,
    resume: true,
  });
  res.status(202).json({ ok: true });
});

/** POST /api/executions/:id/report — generate HTML + JSON report */
executionsRouter.post('/:id/report', requirePermission('report:read'), (req, res) => {
  const db = getDb();
  const exec = db.prepare(`SELECT * FROM executions WHERE id = ?`).get(req.params.id!) as Record<string, unknown> | undefined;
  if (!exec) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const steps = db.prepare(`SELECT * FROM step_runs WHERE execution_id = ? ORDER BY started_at ASC`).all(req.params.id!) as never[];
  const workflowName =
    (db.prepare(`SELECT name FROM workflows WHERE id = ? LIMIT 1`).get(exec.workflow_id) as { name: string } | undefined)?.name ??
    String(exec.workflow_id);

  const result = generateReport({
    execution: {
      id: String(exec.id),
      workflowId: String(exec.workflow_id),
      workflowVersion: String(exec.workflow_version),
      status: String(exec.status),
      environment: String(exec.environment),
      correlationId: (exec.correlation_id as string) ?? null,
      businessKey: (exec.business_key as string) ?? null,
      startedAt: (exec.started_at as string) ?? null,
      finishedAt: (exec.finished_at as string) ?? null,
      createdAt: String(exec.created_at),
      error: exec.error_json ? JSON.parse(String(exec.error_json)) : null,
      createdBy: (exec.created_by as string) ?? null,
    },
    workflowName,
    steps,
  });

  audit({ userId: req.user!.id, actor: req.user!.username, action: 'report_generated', resourceType: 'execution', resourceId: req.params.id!, ip: req.ip });
  res.json({ jsonPath: result.jsonPath, htmlPath: result.htmlPath });
});

/** GET /api/executions/stats — dashboard aggregates */
executionsRouter.get('/stats/overview', requirePermission('execution:read'), (_req, res) => {
  const db = getDb();
  const byStatus = db.prepare(`SELECT status, COUNT(*) AS count FROM executions GROUP BY status`).all();
  const workflows = db.prepare(`SELECT COUNT(DISTINCT id) AS count FROM workflows`).get() as { count: number };
  const apps = db.prepare(`SELECT status, COUNT(*) AS count FROM applications GROUP BY status`).all();
  const recentFailures = db
    .prepare(
      `SELECT id, workflow_id, status, environment, error_json, created_at
       FROM executions WHERE status = 'failed' ORDER BY created_at DESC LIMIT 5`,
    )
    .all();
  const trend = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM executions
       WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-14 days')
       GROUP BY day ORDER BY day`,
    )
    .all();
  const running = db.prepare(`SELECT COUNT(*) AS c FROM executions WHERE status IN ('running','pending','waiting_approval')`).get() as { c: number };
  res.json({ byStatus, workflowCount: workflows.count, appsByStatus: apps, recentFailures, trend, activeExecutions: running.c });
});
