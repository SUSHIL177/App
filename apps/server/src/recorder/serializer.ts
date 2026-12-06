/**
 * Serializes recorded steps into a native UAP workflow definition
 * (schema v1) that passes validateWorkflowFull() and runs on the existing
 * orchestration engine through the browser adapter.
 */

import type { StepDefinition, WorkflowDefinition } from '@uap/workflow-schema';
import type { RecordedStep } from './types.js';

export interface SerializeOptions {
  workflowId: string;
  name: string;
  description?: string;
  environments?: string[];
  owner?: string;
}

const ACTION_TO_OPERATION: Record<RecordedStep['action'], string> = {
  navigate: 'browser.navigate',
  click: 'browser.click',
  fill: 'browser.fill',
  select: 'browser.select',
  check: 'browser.check',
  press: 'browser.press',
  submit: 'browser.press', // submitter click / Enter press
  upload: 'browser.upload',
  scroll: 'browser.scroll',
  back: 'browser.goBack',
  forward: 'browser.goForward',
};

/** Human step name, e.g. "Click “Login”". */
function stepName(step: RecordedStep): string {
  const el = step.element ? `“${step.element}”` : '';
  switch (step.action) {
    case 'navigate': return `Navigate to ${step.url ?? 'page'}`;
    case 'click': return `Click ${el}`;
    case 'fill': return `Fill ${el}`;
    case 'select': return `Select in ${el}`;
    case 'check': return `Toggle ${el}`;
    case 'press': return `Press ${step.key ?? 'key'}`;
    case 'submit': return `Submit ${el || 'form'}`;
    case 'upload': return `Upload file to ${el}`;
    case 'scroll': return `Scroll to ${el || 'page'}`;
    case 'back': return 'Browser back';
    case 'forward': return 'Browser forward';
  }
}

function slug(s: string): string {
  const out = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return out || 'step';
}

function buildInputs(step: RecordedStep): Record<string, unknown> {
  switch (step.action) {
    case 'navigate':
      return { url: step.url, timeoutMs: 30000 };
    case 'back':
    case 'forward':
      return { timeoutMs: 15000 };
    case 'press':
      return {
        locator: step.locator,
        ...(step.locator.frame ? { frame: step.locator.frame } : {}),
        key: step.key ?? 'Enter',
      };
    case 'submit': {
      // Replay a form submission as Enter on the submitter (or the form field)
      if (step.locator.strategy || step.locator.value) {
        return { locator: step.locator, ...(step.locator.frame ? { frame: step.locator.frame } : {}), key: 'Enter' };
      }
      return { key: 'Enter' };
    }
    case 'fill':
      return {
        locator: step.locator,
        ...(step.locator.frame ? { frame: step.locator.frame } : {}),
        value: step.sensitive ? '' : (step.value ?? ''),
        ...(step.sensitive ? { sensitive: true } : {}),
      };
    case 'select':
      return {
        locator: step.locator,
        ...(step.locator.frame ? { frame: step.locator.frame } : {}),
        value: step.value ?? '',
      };
    case 'check':
      return {
        locator: step.locator,
        ...(step.locator.frame ? { frame: step.locator.frame } : {}),
        checked: step.value === 'true',
      };
    case 'scroll':
      return step.locator.value || step.locator.strategy
        ? { locator: step.locator, ...(step.locator.frame ? { frame: step.locator.frame } : {}) }
        : {};
    case 'upload':
      return {
        locator: step.locator,
        ...(step.locator.frame ? { frame: step.locator.frame } : {}),
        filePath: step.value ?? '',
      };
    case 'click':
    default:
      return {
        locator: step.locator,
        ...(step.locator.frame ? { frame: step.locator.frame } : {}),
      };
  }
}

/**
 * Convert recorded steps into a complete WorkflowDefinition.
 * Only enabled steps are serialized; ids are made schema-safe and unique.
 */
export function serializeRecording(steps: RecordedStep[], opts: SerializeOptions): WorkflowDefinition {
  const enabled = steps.filter((s) => s.enabled !== false);
  const usedIds = new Set<string>();
  const wfSteps: StepDefinition[] = enabled.map((step, index) => {
    let id = `rec_${index + 1}_${slug(step.action === 'fill' ? `fill_${step.element}` : step.element || step.action)}`;
    while (usedIds.has(id)) id = `${id}_${index}`;
    usedIds.add(id);

    const def: StepDefinition = {
      id,
      name: stepName(step),
      type: 'browser',
      operation: ACTION_TO_OPERATION[step.action],
      inputs: buildInputs(step),
      timeout: { timeoutMs: step.action === 'navigate' ? 30000 : 15000 },
      retry: { maxAttempts: step.idempotency === 'non-idempotent' ? 1 : 2, initialDelayMs: 500, backoff: 'fixed' },
      idempotency: step.idempotency,
    };
    if (step.description) def.description = step.description;
    if (step.validation && step.validation.length > 0) def.validation = step.validation;
    return def;
  });

  return {
    schemaVersion: 1,
    id: opts.workflowId,
    name: opts.name,
    description:
      opts.description ??
      `Recorded browser workflow (${wfSteps.length} steps). Recorded with UAP Browser Recorder.`,
    version: '1.0.0',
    owner: opts.owner,
    environments: opts.environments && opts.environments.length > 0 ? opts.environments : ['dev'],
    metadata: { source: 'browser-recorder', recordedAt: new Date().toISOString() },
    steps: wfSteps,
    execution: {
      riskLevel: 'medium',
      defaultTimeoutMs: 60000,
      maxParallelism: 1,
    },
    finalValidation: [],
  };
}
