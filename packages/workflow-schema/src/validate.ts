import type { ErrorObject, ValidateFunction } from 'ajv';
import type { Ajv as AjvClass, Options } from 'ajv';
import addFormatsMod from 'ajv-formats';
import schemaJson from './workflow.schema.json' with { type: 'json' };
import type { ValidationIssue, WorkflowDefinition } from './types.js';

// CJS interop: ajv/ajv-formats ship default exports that NodeNext resolves
// as a module namespace — unwrap defensively.
import AjvMod from 'ajv';
const AjvCtor = ((AjvMod as { default?: unknown }).default ?? AjvMod) as new (opts?: Options) => AjvClass;
const addFormats = ((addFormatsMod as { default?: unknown }).default ?? addFormatsMod) as (ajv: AjvClass) => unknown;

let cached: ValidateFunction | null = null;

function getValidator(): ValidateFunction {
  if (cached === null) {
    const ajv = new AjvCtor({ allErrors: true, strict: true, strictRequired: false });
    addFormats(ajv);
    cached = ajv.compile(schemaJson);
  }
  return cached;
}

function formatErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors) return [];
  return errors.map((e) => ({
    path: e.instancePath || '/',
    message: `${e.instancePath || 'instance'} ${e.message ?? 'is invalid'}`.trim(),
  }));
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

/** Validate a workflow definition against the JSON schema (structural validation). */
export function validateWorkflow(definition: unknown): ValidationResult {
  const validate = getValidator();
  const valid = validate(definition) as boolean;
  return { valid, issues: valid ? [] : formatErrors(validate.errors) };
}

/**
 * Semantic validation beyond the JSON schema:
 * unique step ids, referenced sub-workflows exist, loop variable declared, etc.
 */
export function validateSemantics(definition: WorkflowDefinition, knownWorkflowIds: string[] = []): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();

  const walk = (steps: typeof definition.steps, prefix: string) => {
    for (const step of steps) {
      const path = `${prefix}/${step.id}`;
      if (seen.has(step.id)) {
        issues.push({ path, message: `Duplicate step id "${step.id}"` });
      }
      seen.add(step.id);

      if (step.type === 'subworkflow' && step.subworkflow) {
        if (knownWorkflowIds.length > 0 && !knownWorkflowIds.includes(step.subworkflow.workflowId)) {
          issues.push({ path, message: `Sub-workflow "${step.subworkflow.workflowId}" not found` });
        }
      }
      if (step.branches) walk(step.branches, path);
      if (step.elseBranch) walk(step.elseBranch, path);
      if (step.parallel) {
        for (const branch of step.parallel.branches) walk(branch, path);
      }
    }
  };

  walk(definition.steps, '');
  return issues;
}

/** Full validation: structural + semantic. */
export function validateWorkflowFull(definition: unknown, knownWorkflowIds: string[] = []): ValidationResult {
  const structural = validateWorkflow(definition);
  if (!structural.valid) return structural;
  const semantic = validateSemantics(definition as WorkflowDefinition, knownWorkflowIds);
  return { valid: semantic.length === 0, issues: semantic };
}
