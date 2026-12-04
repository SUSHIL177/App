import crypto from 'node:crypto';
import type {
  RetryPolicy,
  StepDefinition,
  ValidationRule,
  WorkflowDefinition,
} from '@uap/workflow-schema';
import { defaultRegistry, type AdapterRegistry } from '../adapters/registry.js';
import { AdapterError, type AdapterAppContext, type ExecutionContext } from '../adapters/types.js';
import { closeBrowserSessions } from '../adapters/browser.js';
import { getDb, newId } from '../db/database.js';
import { config } from '../config.js';
import { openSecret } from '../security/crypto.js';
import { logger } from '../logger.js';
import { evaluateCondition, evaluateExpression, interpolateDeep } from './expression.js';
import { runValidationRules, type RuleResult } from '../rules/engine.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ExecutionRecord {
  id: string;
  workflowId: string;
  workflowVersion: string;
  status: string;
  environment: string;
  correlationId: string | null;
  businessKey: string | null;
  inputs: Record<string, unknown>;
  state: Record<string, unknown>;
  context: Record<string, unknown>;
}

export interface RunOptions {
  executionId: string;
  workflow: WorkflowDefinition;
  inputs: Record<string, unknown>;
  environment: string;
  actor: string;
  role: string;
  correlationId?: string;
  /** Resume after approval / recovery: skip steps already recorded as succeeded */
  resume?: boolean;
}

export interface StepOutcome {
  stepId: string;
  status: 'succeeded' | 'failed' | 'skipped' | 'waiting';
  output?: Record<string, unknown>;
  error?: unknown;
  attempts: number;
  durationMs: number;
  validations?: RuleResult[];
}

export class ExecutionCancelledError extends Error {
  constructor() {
    super('Execution cancelled');
    this.name = 'ExecutionCancelledError';
  }
}

export class EmergencyStopError extends Error {
  constructor() {
    super('Emergency stop engaged — execution halted');
    this.name = 'EmergencyStopError';
  }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export class ExecutionEngine {
  private abortControllers = new Map<string, AbortController>();

  constructor(private readonly registry: AdapterRegistry = defaultRegistry) {}

  cancel(executionId: string): void {
    this.abortControllers.get(executionId)?.abort(new ExecutionCancelledError());
  }

  isRunning(executionId: string): boolean {
    return this.abortControllers.has(executionId);
  }

  async run(opts: RunOptions): Promise<{ status: string; context: Record<string, unknown>; error?: unknown }> {
    const { executionId, workflow, inputs, environment, actor } = opts;
    const db = getDb();

    const abort = new AbortController();
    this.abortControllers.set(executionId, abort);

    const runContext: Record<string, unknown> = {
      inputs: { ...defaultsFromWorkflow(workflow), ...inputs },
      steps: {},
      vars: {},
      env: { name: environment, ...envVars() },
      execution: { id: executionId, correlationId: opts.correlationId ?? null, startedAt: new Date().toISOString() },
    };

    this.updateExecution(executionId, {
      status: 'running',
      state: { phase: 'running', currentStep: null },
      context: runContext,
      startedAt: new Date().toISOString(),
    });

    const completedSteps = new Set<string>();
    if (opts.resume) {
      const rows = db
        .prepare(`SELECT step_id FROM step_runs WHERE execution_id = ? AND status = 'succeeded'`)
        .all(executionId) as { step_id: string }[];
      for (const r of rows) completedSteps.add(r.step_id);
    }

    const execCtx: ExecContext = {
      executionId,
      environment,
      actor,
      role: opts.role,
      runContext,
      signal: abort.signal,
      completedSteps,
      waiting: false,
      validationResults: [],
      stepOutputs: {},
    };

    try {
      this.assertEmergencyStop();
      await this.runSteps(workflow.steps, execCtx, null);
      // Final cross-step validation
      if (workflow.finalValidation?.length) {
        const results = runValidationRules(workflow.finalValidation, runContext);
        execCtx.validationResults.push(...results);
        const hardFailures = results.filter((r) => !r.passed && r.severity === 'error');
        if (hardFailures.length > 0) {
          throw new AdapterError({
            classification: 'business_rule',
            retryable: false,
            message: `Final validation failed: ${hardFailures.map((f) => f.message).join('; ')}`,
            details: { failures: hardFailures },
          });
        }
      }
      this.updateExecution(executionId, {
        status: execCtx.waiting ? 'waiting_approval' : 'succeeded',
        state: { phase: 'done' },
        context: runContext,
        finishedAt: execCtx.waiting ? null : new Date().toISOString(),
      });
      return { status: execCtx.waiting ? 'waiting_approval' : 'succeeded', context: runContext };
    } catch (err) {
      const cancelled = err instanceof ExecutionCancelledError || abort.signal.aborted;
      const status = cancelled ? 'cancelled' : 'failed';
      this.updateExecution(executionId, {
        status,
        state: { phase: 'error' },
        context: runContext,
        error: serializeError(err),
        finishedAt: new Date().toISOString(),
      });
      logger.error('execution failed', { executionId, error: serializeError(err) });
      return { status, context: runContext, error: serializeError(err) };
    } finally {
      this.abortControllers.delete(executionId);
      await closeBrowserSessions(executionId);
    }
  }

  // -------------------------------------------------------------------------
  // Step sequencing
  // -------------------------------------------------------------------------

  private async runSteps(steps: StepDefinition[], ctx: ExecContext, parentStepId: string | null): Promise<void> {
    for (const step of steps) {
      this.assertEmergencyStop();
      if (ctx.signal.aborted) throw new ExecutionCancelledError();
      if (ctx.waiting) return; // approval paused the run

      // Resume support: already-succeeded steps are skipped (idempotent recovery)
      if (ctx.completedSteps.has(step.id)) {
        const prior = this.loadPriorOutput(ctx.executionId, step.id);
        if (prior) {
          ctx.runContext.steps = { ...(ctx.runContext.steps as Record<string, unknown>), [step.id]: prior };
          continue;
        }
      }

      // Conditional guard
      if (step.when && !evaluateCondition(step.when, ctx.runContext)) {
        this.recordStep(ctx.executionId, step, 'skipped', null, null, 0, 1, null);
        continue;
      }

      switch (step.type) {
        case 'condition':
          await this.runCondition(step, ctx);
          break;
        case 'loop':
          await this.runLoop(step, ctx);
          break;
        case 'parallel':
          await this.runParallel(step, ctx);
          break;
        case 'subworkflow':
          await this.runSubworkflow(step, ctx);
          break;
        case 'approval':
          await this.runApproval(step, ctx);
          break;
        case 'wait':
          await this.runWait(step, ctx);
          break;
        default:
          await this.runActionStep(step, ctx);
      }
      if (ctx.waiting) return;
    }
    void parentStepId;
  }

  private async runCondition(step: StepDefinition, ctx: ExecContext): Promise<void> {
    const expr = (step.inputs?.expression as string) ?? (step.inputs?.condition as string) ?? 'false';
    let passed = false;
    try {
      passed = evaluateCondition(String(expr), ctx.runContext);
    } catch (err) {
      this.failStep(ctx, step, err, 1, Date.now());
      throw err;
    }
    const branch = passed ? step.branches ?? [] : step.elseBranch ?? [];
    this.recordStep(ctx.executionId, step, 'succeeded', { condition: expr, result: passed }, null, 0, 1, null);
    // Record branch entry for reporting
    ctx.runContext.steps = {
      ...(ctx.runContext.steps as Record<string, unknown>),
      [step.id]: { output: { condition: expr, result: passed, branchTaken: passed ? 'then' : 'else' } },
    };
    await this.runSteps(branch, ctx, step.id);
  }

  private async runLoop(step: StepDefinition, ctx: ExecContext): Promise<void> {
    const loopCfg = step.loop!;
    let items: unknown[] = [];
    try {
      const raw = evaluateExpression(loopCfg.over, ctx.runContext);
      items = Array.isArray(raw) ? raw : raw !== null && raw !== undefined ? [raw] : [];
    } catch (err) {
      this.failStep(ctx, step, err, 1, Date.now());
      throw err;
    }
    const max = loopCfg.maxIterations ?? 1000;
    if (items.length > max) {
      const err = new Error(`Loop over ${items.length} items exceeds maxIterations ${max}`);
      this.failStep(ctx, step, err, 1, Date.now());
      throw err;
    }
    const outputs: unknown[] = [];
    const t0 = Date.now();
    let iterations = 0;
    for (let i = 0; i < items.length; i++) {
      this.assertEmergencyStop();
      if (ctx.signal.aborted) throw new ExecutionCancelledError();
      ctx.runContext[loopCfg.itemVariable] = items[i];
      ctx.runContext['__loop'] = { ...(ctx.runContext['__loop'] as object), [step.id]: { index: i, item: items[i] } };
      await this.runSteps(step.branches ?? [], ctx, step.id);
      iterations++;
      outputs.push(ctx.runContext[loopCfg.itemVariable]);
    }
    delete ctx.runContext[loopCfg.itemVariable];
    const output = { iterations, items: items.length };
    this.recordStep(ctx.executionId, step, 'succeeded', { over: loopCfg.over }, output, Date.now() - t0, 1, null);
    ctx.runContext.steps = { ...(ctx.runContext.steps as Record<string, unknown>), [step.id]: { output } };
  }

  private async runParallel(step: StepDefinition, ctx: ExecContext): Promise<void> {
    const mode = step.parallel?.mode ?? 'all';
    const branches = step.parallel?.branches ?? [];
    const results = await Promise.allSettled(
      branches.map((branch) => {
        // Each branch shares the run context (documented behavior) but gets
        // its own completed-step set so resume semantics stay per-execution.
        const branchCtx: ExecContext = { ...ctx, completedSteps: new Set(ctx.completedSteps) };
        return this.runSteps(branch, branchCtx, step.id);
      }),
    );
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (mode === 'all' && rejected.length > 0) {
      const err = rejected[0]!.reason;
      this.failStep(ctx, step, err, 1, Date.now());
      throw err;
    }
    const output = { mode, branches: branches.length, failed: rejected.length };
    this.recordStep(ctx.executionId, step, 'succeeded', null, output, 0, 1, null);
    ctx.runContext.steps = { ...(ctx.runContext.steps as Record<string, unknown>), [step.id]: { output } };
  }

  private async runSubworkflow(step: StepDefinition, ctx: ExecContext): Promise<void> {
    const db = getDb();
    const wfId = step.subworkflow!.workflowId;
    const row = db
      .prepare(`SELECT definition_json FROM workflows WHERE id = ? AND enabled = 1 ORDER BY version DESC LIMIT 1`)
      .get(wfId) as { definition_json: string } | undefined;
    if (!row) {
      const err = new Error(`Sub-workflow "${wfId}" not found`);
      this.failStep(ctx, step, err, 1, Date.now());
      throw err;
    }
    const def = JSON.parse(row.definition_json) as WorkflowDefinition;
    const mapped = step.subworkflow!.inputMapping
      ? interpolateDeep(step.subworkflow!.inputMapping, ctx.runContext)
      : (ctx.runContext.inputs as Record<string, unknown>);
    const savedInputs = ctx.runContext.inputs;
    const savedSteps = ctx.runContext.steps;
    ctx.runContext.inputs = mapped;
    ctx.runContext.steps = {};
    try {
      await this.runSteps(def.steps, ctx, step.id);
      const output = { subworkflowId: wfId, steps: ctx.runContext.steps };
      this.recordStep(ctx.executionId, step, 'succeeded', null, output, 0, 1, null);
      ctx.runContext.steps = { ...(savedSteps as Record<string, unknown>), [step.id]: { output } };
    } catch (err) {
      ctx.runContext.inputs = savedInputs;
      ctx.runContext.steps = savedSteps;
      this.failStep(ctx, step, err, 1, Date.now());
      throw err;
    }
    ctx.runContext.inputs = savedInputs;
  }

  private async runApproval(step: StepDefinition, ctx: ExecContext): Promise<void> {
    const db = getDb();
    const approvalId = newId('apr');
    db.prepare(
      `INSERT INTO approvals (id, execution_id, step_id, required_role) VALUES (?, ?, ?, ?)`,
    ).run(approvalId, ctx.executionId, step.id, step.approval!.requiredRole);
    this.recordStep(ctx.executionId, step, 'waiting', null, null, 0, 1, null);
    ctx.waiting = true;
    this.updateExecution(ctx.executionId, {
      status: 'waiting_approval',
      state: { phase: 'waiting_approval', approvalId, stepId: step.id },
    });
    logger.info('approval requested', { executionId: ctx.executionId, step: step.id, approvalId });
  }

  private async runWait(step: StepDefinition, ctx: ExecContext): Promise<void> {
    const waitCfg = step.wait!;
    const until = waitCfg.until;
    const poll = waitCfg.pollIntervalMs ?? 2000;
    const timeout = waitCfg.timeoutMs ?? 60000;
    const t0 = Date.now();

    if (!until) {
      // Plain delay (bounded)
      await delay(Math.min(timeout, 5000), ctx.signal);
      this.recordStep(ctx.executionId, step, 'succeeded', null, { waitedMs: Date.now() - t0 }, Date.now() - t0, 1, null);
      return;
    }

    while (Date.now() - t0 < timeout) {
      this.assertEmergencyStop();
      if (ctx.signal.aborted) throw new ExecutionCancelledError();
      let ok = false;
      try {
        ok = evaluateCondition(until, ctx.runContext);
      } catch {
        ok = false;
      }
      if (ok) {
        const durationMs = Date.now() - t0;
        this.recordStep(ctx.executionId, step, 'succeeded', { until }, { satisfied: true, durationMs }, durationMs, 1, null);
        ctx.runContext.steps = { ...(ctx.runContext.steps as Record<string, unknown>), [step.id]: { output: { satisfied: true } } };
        return;
      }
      await delay(poll, ctx.signal);
    }
    const err = new AdapterError({
      classification: 'timeout',
      retryable: true,
      message: `wait.until timed out after ${timeout}ms: ${until}`,
    });
    this.failStep(ctx, step, err, 1, Date.now());
    throw err;
  }

  // -------------------------------------------------------------------------
  // Action steps with retry / validation / checkpointing
  // -------------------------------------------------------------------------

  private async runActionStep(step: StepDefinition, ctx: ExecContext): Promise<void> {
    const retry: RetryPolicy = step.retry ?? (ctx.workflowDefaultRetry as RetryPolicy) ?? { maxAttempts: 1, initialDelayMs: 0 };
    const adapterType =
      step.type === 'connector'
        ? String(step.inputs?.adapter ?? 'api')
        : step.type === 'validate'
          ? 'transform'
          : step.type;
    const adapter = this.registry.get(adapterType);
    const inputs = step.inputs ? (interpolateDeep(step.inputs, ctx.runContext) as Record<string, unknown>) : {};
    const appCtx = step.applicationId ? this.loadAppContext(step.applicationId, ctx) : null;

    const execCtxBase: ExecutionContext = {
      executionId: ctx.executionId,
      environment: ctx.environment,
      actor: ctx.actor,
      runContext: ctx.runContext,
      app: appCtx,
      signal: ctx.signal,
      egressAllowlist: config.egressAllowlist,
    };

    const maxAttempts = Math.max(1, retry.maxAttempts);
    let attempt = 0;
    let lastError: unknown;

    while (attempt < maxAttempts) {
      attempt++;
      this.assertEmergencyStop();
      if (ctx.signal.aborted) throw new ExecutionCancelledError();

      const stepRunId = newId('srun');
      const startedAt = new Date().toISOString();
      const t0 = Date.now();

      dbInsert('step_runs', {
        id: stepRunId,
        execution_id: ctx.executionId,
        step_id: step.id,
        step_name: step.name,
        step_type: step.type,
        attempt,
        status: 'running',
        input_json: JSON.stringify(inputs),
        started_at: startedAt,
      });

      try {
        const result = await this.withTimeout(
          adapter.execute({ operation: step.operation ?? defaultOperation(step.type), inputs }, execCtxBase),
          step.timeout?.timeoutMs ?? (ctx.workflowDefaultTimeout as number) ?? 60000,
          ctx.signal,
        );

        // Step-level validation rules
        const localCtx = { ...ctx.runContext, steps: { ...(ctx.runContext.steps as object), [step.id]: { output: result.output } } };
        let validations: RuleResult[] = [];
        if (step.validation?.length) {
          validations = runValidationRules(step.validation, localCtx);
          const failed = validations.filter((v) => !v.passed && v.severity === 'error');
          if (failed.length > 0) {
            throw new AdapterError({
              classification: 'business_rule',
              retryable: false,
              message: `Validation failed: ${failed.map((f) => f.message).join('; ')}`,
              details: { validations },
            });
          }
        }

        const durationMs = Date.now() - t0;
        dbUpdate('step_runs', stepRunId, {
          status: 'succeeded',
          output_json: JSON.stringify(result.output),
          validation_json: JSON.stringify(validations),
          finished_at: new Date().toISOString(),
          duration_ms: durationMs,
        });

        ctx.runContext.steps = {
          ...(ctx.runContext.steps as Record<string, unknown>),
          [step.id]: { output: result.output, metrics: result.metrics ?? {} },
        };
        if (step.outputsTo) {
          setPath(ctx.runContext, step.outputsTo, result.output);
        }
        ctx.completedSteps.add(step.id);
        return;
      } catch (err) {
        if (ctx.signal.aborted) throw new ExecutionCancelledError();
        lastError = err;
        const durationMs = Date.now() - t0;
        const info = err instanceof AdapterError ? err : null;
        const retryable = info ? info.info.retryable : isRetryableUnknown(err);

        dbUpdate('step_runs', stepRunId, {
          status: 'failed',
          error_json: JSON.stringify(serializeError(err)),
          finished_at: new Date().toISOString(),
          duration_ms: durationMs,
        });

        // Non-idempotent steps: never blind-retry
        if (step.idempotency === 'non-idempotent' && attempt < maxAttempts) {
          logger.warn('blocking retry of non-idempotent step', { executionId: ctx.executionId, step: step.id });
          break;
        }

        const retryOn = retry.retryOn;
        const classOk = !retryOn || !info || retryOn.includes(info.info.classification);
        if (!retryable || !classOk || attempt >= maxAttempts) break;

        const delayMs = computeBackoff(retry, attempt);
        logger.info('retrying step', { executionId: ctx.executionId, step: step.id, attempt, delayMs });
        await delay(delayMs, ctx.signal);
      }
    }

    // onError policy
    if (step.onError === 'continue' || step.onError === 'skip') {
      const err = lastError instanceof Error ? lastError : new Error(String(lastError));
      this.recordStep(ctx.executionId, step, 'skipped', null, { suppressed: true, error: serializeError(err) }, 0, attempt, null);
      logger.warn('step failed but onError=continue', { executionId: ctx.executionId, step: step.id });
      return;
    }
    // Failure already persisted per-attempt in the catch above.
    throw lastError;
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, signal: AbortSignal): Promise<T> {
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new AdapterError({ classification: 'timeout', retryable: true, message: `Step timed out after ${timeoutMs}ms` }));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new ExecutionCancelledError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  }

  private failStep(ctx: ExecContext, step: StepDefinition, err: unknown, attempts: number, _t: number): void {
    const validations = ctx.validationResults;
    this.recordStep(ctx.executionId, step, 'failed', null, { error: serializeError(err) }, 0, attempts, validations.length ? validations : null);
  }

  // -------------------------------------------------------------------------
  // Persistence helpers
  // -------------------------------------------------------------------------

  private recordStep(
    executionId: string,
    step: StepDefinition,
    status: 'succeeded' | 'failed' | 'skipped' | 'waiting' | 'cancelled',
    input: unknown,
    output: unknown,
    durationMs: number,
    attempt: number,
    validations: unknown,
  ): void {
    dbInsert('step_runs', {
      id: newId('srun'),
      execution_id: executionId,
      step_id: step.id,
      step_name: step.name,
      step_type: step.type,
      attempt,
      status,
      input_json: input ? JSON.stringify(input) : null,
      output_json: output ? JSON.stringify(output) : null,
      validation_json: validations ? JSON.stringify(validations) : null,
      started_at: new Date().toISOString(),
      finished_at: new Date().toISOString(),
      duration_ms: durationMs,
    });
  }

  private loadPriorOutput(executionId: string, stepId: string): Record<string, unknown> | null {
    const db = getDb();
    const row = db
      .prepare(`SELECT output_json FROM step_runs WHERE execution_id = ? AND step_id = ? AND status = 'succeeded' ORDER BY started_at DESC LIMIT 1`)
      .get(executionId, stepId) as { output_json: string | null } | undefined;
    if (!row?.output_json) return null;
    try {
      return { output: JSON.parse(row.output_json) } as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private updateExecution(
    id: string,
    patch: {
      status?: string;
      state?: Record<string, unknown>;
      context?: Record<string, unknown>;
      error?: unknown;
      startedAt?: string | null;
      finishedAt?: string | null;
    },
  ): void {
    const db = getDb();
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.status !== undefined) {
      sets.push('status = ?');
      values.push(patch.status);
    }
    if (patch.state !== undefined) {
      sets.push('state_json = ?');
      values.push(JSON.stringify(patch.state));
    }
    if (patch.context !== undefined) {
      sets.push('context_json = ?');
      values.push(JSON.stringify(maskContext(patch.context)));
    }
    if (patch.error !== undefined) {
      sets.push('error_json = ?');
      values.push(patch.error === null ? null : JSON.stringify(patch.error));
    }
    if (patch.startedAt !== undefined) {
      sets.push('started_at = ?');
      values.push(patch.startedAt);
    }
    if (patch.finishedAt !== undefined) {
      sets.push('finished_at = ?');
      values.push(patch.finishedAt);
    }
    sets.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
    values.push(id);
    db.prepare(`UPDATE executions SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  }

  private loadAppContext(applicationId: string, ctx: ExecContext): AdapterAppContext | null {
    const db = getDb();
    const row = db.prepare(`SELECT * FROM applications WHERE id = ?`).get(applicationId) as
      | {
          id: string;
          base_url: string | null;
          environment: string;
          config_json: string;
          security_class: string;
        }
      | undefined;
    if (!row) return null;

    // Decrypt vault secrets in-memory only
    const secrets: Record<string, string> = {};
    const credRows = db
      .prepare(`SELECT name, kind, ciphertext, iv, auth_tag FROM credentials WHERE application_id = ?`)
      .all(applicationId) as { name: string; kind: string; ciphertext: Buffer; iv: Buffer; auth_tag: Buffer }[];
    if (credRows.length > 0) {
      for (const c of credRows) {
        try {
          secrets[c.name] = openSecret({ ciphertext: c.ciphertext, iv: c.iv, authTag: c.auth_tag });
          if (c.kind === 'basic') {
            // basic stores "user:pass" — split for adapter convenience
            const idx = secrets[c.name]!.indexOf(':');
            if (idx > 0) {
              secrets.username = secrets[c.name]!.slice(0, idx);
              secrets.password = secrets[c.name]!.slice(idx + 1);
            }
          }
        } catch (err) {
          logger.error('vault decryption failed', { applicationId, credential: c.name, error: String(err) });
        }
      }
    }

    return {
      applicationId: row.id,
      baseUrl: row.base_url ?? undefined,
      environment: row.environment,
      config: JSON.parse(row.config_json) as Record<string, unknown>,
      secrets,
    };
    void ctx;
  }

  private assertEmergencyStop(): void {
    const db = getDb();
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'emergency_stop'`).get() as { value: string } | undefined;
    if (row?.value === 'true') throw new EmergencyStopError();
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

interface ExecContext {
  executionId: string;
  environment: string;
  actor: string;
  role: string;
  runContext: Record<string, unknown>;
  signal: AbortSignal;
  completedSteps: Set<string>;
  waiting: boolean;
  validationResults: RuleResult[];
  stepOutputs: Record<string, unknown>;
  workflowDefaultRetry?: RetryPolicy;
  workflowDefaultTimeout?: number;
}

function defaultOperation(type: string): string {
  const map: Record<string, string> = {
    api: 'http.request',
    browser: 'browser.navigate',
    database: 'db.query',
    file: 'file.read',
    edi: 'edi.parse',
    transform: 'transform.map',
    validate: 'transform.assert',
    connector: 'http.request',
  };
  return map[type] ?? type;
}

function defaultsFromWorkflow(wf: WorkflowDefinition): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(wf.inputs ?? {})) {
    if (v.default !== undefined) out[k] = v.default;
  }
  return out;
}

function envVars(): Record<string, string> {
  return {
    NODE_ENV: process.env.NODE_ENV ?? 'development',
  };
}

function computeBackoff(retry: RetryPolicy, attempt: number): number {
  const base = retry.initialDelayMs;
  const max = retry.maxDelayMs ?? 30000;
  if (retry.backoff === 'exponential') {
    return Math.min(max, base * 2 ** (attempt - 1));
  }
  return Math.min(max, base);
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new ExecutionCancelledError());
      },
      { once: true },
    );
  });
}

function isRetryableUnknown(err: unknown): boolean {
  if (err instanceof Error) {
    if (/timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|429|503/i.test(err.message)) return true;
    if (err.name === 'ExecutionCancelledError' || err.name === 'EmergencyStopError') return false;
  }
  return false;
}

export function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof AdapterError) {
    return { message: err.message, classification: err.info.classification, retryable: err.info.retryable, details: err.info.details };
  }
  if (err instanceof Error) {
    return { message: err.message, name: err.name };
  }
  return { message: String(err) };
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.').filter(Boolean);
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i]!;
    if (typeof cur[p] !== 'object' || cur[p] === null) cur[p] = {};
    cur = cur[p] as Record<string, unknown>;
  }
  if (parts.length > 0) cur[parts[parts.length - 1]!] = value;
}

function dbInsert(table: string, row: Record<string, unknown>): void {
  const db = getDb();
  const keys = Object.keys(row);
  const placeholders = keys.map(() => '?').join(', ');
  db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${placeholders})`).run(...Object.values(row));
}

function dbUpdate(table: string, id: string, patch: Record<string, unknown>): void {
  const db = getDb();
  const keys = Object.keys(patch);
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE ${table} SET ${sets} WHERE id = ?`).run(...Object.values(patch), id);
}

/** Strip obviously sensitive keys from persisted context snapshots. */
function maskContext(ctx: Record<string, unknown>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(ctx)) as Record<string, unknown>;
  const scrub = (obj: Record<string, unknown>): void => {
    for (const [k, v] of Object.entries(obj)) {
      if (/password|secret|token|authorization|api[-_]?key/i.test(k)) obj[k] = '***';
      else if (v && typeof v === 'object' && !Array.isArray(v)) scrub(v as Record<string, unknown>);
    }
  };
  scrub(clone);
  return clone;
}

export function generateCorrelationId(businessKey?: string): string {
  const rand = crypto.randomBytes(6).toString('hex');
  return businessKey ? `${businessKey}:${rand}` : `cor_${Date.now().toString(36)}_${rand}`;
}
