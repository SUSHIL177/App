import { evaluateCondition } from '../engine/expression.js';
import type { ValidationRule } from '@uap/workflow-schema';

export interface RuleResult {
  id: string;
  passed: boolean;
  severity: 'error' | 'warning';
  message: string;
}

/**
 * Business rule & validation engine — independent from the automation engine.
 * Rules are plain expressions over the run context, so business users can
 * define them without touching platform code.
 */
export function runValidationRules(rules: ValidationRule[], context: Record<string, unknown>): RuleResult[] {
  return rules.map((rule) => {
    let passed = false;
    let message = rule.message ?? `Rule ${rule.id}`;
    try {
      passed = evaluateCondition(rule.expression, context);
    } catch (err) {
      passed = false;
      message = `${message} (expression error: ${err instanceof Error ? err.message : String(err)})`;
    }
    if (!passed && rule.message) message = rule.message;
    if (passed && rule.message) message = rule.message;
    return { id: rule.id, passed, severity: rule.severity ?? 'error', message };
  });
}

/**
 * Cross-system reconciliation: compare mapped fields between two payloads.
 * Produces a mismatch report used by validation steps and HTML reports.
 */
export interface FieldMapping {
  name: string;
  sourcePath: string;
  targetPath: string;
  /** Optional numeric tolerance for amounts */
  tolerance?: number;
  required?: boolean;
}

export interface MismatchReport {
  field: string;
  source: unknown;
  target: unknown;
  reason: 'missing_source' | 'missing_target' | 'value_mismatch';
  message: string;
}

export function reconcile(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  mappings: FieldMapping[],
): { matched: number; mismatches: MismatchReport[] } {
  const mismatches: MismatchReport[] = [];
  let matched = 0;

  for (const m of mappings) {
    const s = getPath(source, m.sourcePath);
    const t = getPath(target, m.targetPath);

    if (s === null || s === undefined) {
      if (m.required !== false) {
        mismatches.push({ field: m.name, source: s, target: t, reason: 'missing_source', message: `Source field "${m.sourcePath}" missing` });
      }
      continue;
    }
    if (t === null || t === undefined) {
      if (m.required !== false) {
        mismatches.push({ field: m.name, source: s, target: t, reason: 'missing_target', message: `Target field "${m.targetPath}" missing` });
      }
      continue;
    }

    if (typeof s === 'number' && typeof t === 'number') {
      const tol = m.tolerance ?? 0;
      if (Math.abs(s - t) > tol) {
        mismatches.push({ field: m.name, source: s, target: t, reason: 'value_mismatch', message: `Values differ by ${Math.abs(s - t)} (tolerance ${tol})` });
      } else matched++;
      continue;
    }

    if (JSON.stringify(s) !== JSON.stringify(t)) {
      mismatches.push({ field: m.name, source: s, target: t, reason: 'value_mismatch', message: `Values differ` });
    } else matched++;
  }

  return { matched, mismatches };
}

function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur ?? null;
}
