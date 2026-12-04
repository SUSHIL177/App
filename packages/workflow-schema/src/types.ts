/**
 * UAP Workflow Definition — TypeScript types (schema version 1).
 * The canonical machine-readable schema lives in workflow.schema.json.
 */

export const SCHEMA_VERSION = 1;

export type StepType =
  | 'browser'
  | 'api'
  | 'database'
  | 'file'
  | 'edi'
  | 'connector'
  | 'transform'
  | 'validate'
  | 'condition'
  | 'loop'
  | 'parallel'
  | 'subworkflow'
  | 'approval'
  | 'wait';

export type RetryBackoff = 'fixed' | 'exponential';

export interface RetryPolicy {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs?: number;
  backoff?: RetryBackoff;
  /** Only retry these error classifications. Empty/absent = retry all retryable errors. */
  retryOn?: string[];
}

export interface TimeoutPolicy {
  timeoutMs: number;
}

export interface WhenCondition {
  /** Expression evaluated against the run context, e.g. "{{steps.s1.output.status}} == 'shipped'" */
  expression: string;
}

export interface ValidationRule {
  id: string;
  /** Expression that must evaluate truthy for the rule to pass */
  expression: string;
  message?: string;
  severity?: 'error' | 'warning';
}

export interface StepDefinition {
  id: string;
  name: string;
  type: StepType;
  description?: string;
  /** Skip this step unless expression is truthy */
  when?: string;
  /** Application registry id this step operates against */
  applicationId?: string;
  /** Adapter operation name, e.g. "http.request", "browser.click" */
  operation?: string;
  /** Static + templated inputs */
  inputs?: Record<string, unknown>;
  /** Where to store the result: "{{steps.<id>.output}}" is always available as steps.<id>.output */
  outputsTo?: string;
  timeout?: TimeoutPolicy;
  retry?: RetryPolicy;
  validation?: ValidationRule[];
  onError?: 'fail' | 'continue' | 'skip';
  /** For condition/loop/parallel containers */
  branches?: StepDefinition[];
  elseBranch?: StepDefinition[];
  loop?: {
    over: string;
    itemVariable: string;
    maxIterations?: number;
  };
  parallel?: {
    /** Each branch is an ordered sequence of steps */
    branches: StepDefinition[][];
    mode?: 'all' | 'any';
  };
  subworkflow?: {
    workflowId: string;
    inputMapping?: Record<string, unknown>;
  };
  approval?: {
    requiredRole: string;
    timeoutMs?: number;
  };
  wait?: {
    /** Poll-based wait: re-evaluate expression until truthy or timeout */
    until?: string;
    pollIntervalMs?: number;
    timeoutMs?: number;
  };
  /** Marks the step as non-idempotent — engine will refuse blind retries */
  idempotency?: 'idempotent' | 'non-idempotent';
  tags?: string[];
}

export interface WorkflowDefinition {
  schemaVersion: number;
  id: string;
  name: string;
  description?: string;
  version: string;
  owner?: string;
  /** Environment isolation: steps only run where env matches */
  environments?: string[];
  /** free-form business metadata: transaction ids, correlation keys, etc. */
  metadata?: Record<string, unknown>;
  inputs?: Record<string, { type: string; required?: boolean; default?: unknown; description?: string }>;
  steps: StepDefinition[];
  /** Global execution policy */
  execution?: {
    maxParallelism?: number;
    defaultTimeoutMs?: number;
    defaultRetry?: RetryPolicy;
    /** Emergency-stop / high-risk gating */
    riskLevel?: 'low' | 'medium' | 'high';
    requiresApproval?: boolean;
  };
  /** Rules evaluated after all steps complete (cross-step assertions) */
  finalValidation?: ValidationRule[];
}

export interface ValidationIssue {
  path: string;
  message: string;
}
