/** Adapter framework — every automation technology implements this interface. */

import type { Role } from '../security/rbac.js';

export interface AdapterAppContext {
  applicationId?: string;
  baseUrl?: string;
  environment: string;
  config: Record<string, unknown>;
  /** Decrypted secrets for this application (in-memory only, never logged) */
  secrets: Record<string, string>;
}

export interface ExecutionContext {
  executionId: string;
  correlationId?: string;
  environment: string;
  actor: string;
  /** Shared mutable run context used by the expression engine */
  runContext: Record<string, unknown>;
  app: AdapterAppContext | null;
  /** Cooperative cancellation */
  signal: AbortSignal;
  egressAllowlist: string[];
}

export interface AdapterRequest {
  operation: string;
  inputs: Record<string, unknown>;
}

export interface AdapterResult {
  output: Record<string, unknown>;
  /** Optional structured metrics for reporting */
  metrics?: Record<string, number | string>;
}

export interface AdapterErrorInfo {
  classification:
    | 'browser' | 'application' | 'api' | 'auth' | 'database'
    | 'network' | 'integration' | 'file' | 'edi'
    | 'business_rule' | 'data_mismatch' | 'timeout'
    | 'downstream' | 'config' | 'unknown';
  retryable: boolean;
  message: string;
  details?: Record<string, unknown>;
}

export class AdapterError extends Error {
  constructor(public readonly info: AdapterErrorInfo) {
    super(info.message);
    this.name = 'AdapterError';
  }
}

export interface AutomationAdapter {
  /** e.g. "api", "browser", "database", "file", "edi", "transform" */
  readonly type: string;
  operations(): string[];
  execute(req: AdapterRequest, ctx: ExecutionContext): Promise<AdapterResult>;
}

/** Guard outbound HTTP(S) against the configured egress allowlist. */
export function assertEgressAllowed(url: string, allowlist: string[]): void {
  if (allowlist.length === 0) return;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new AdapterError({
      classification: 'config',
      retryable: false,
      message: `Invalid URL: ${url}`,
    });
  }
  const ok = allowlist.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  if (!ok) {
    throw new AdapterError({
      classification: 'network',
      retryable: false,
      message: `Egress blocked: host "${host}" is not in allowlist`,
    });
  }
}

/** Placeholder used when a step needs a role check at adapter level. */
export interface StepSecurityContext {
  role: Role;
  environment: string;
}
