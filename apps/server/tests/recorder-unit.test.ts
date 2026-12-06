import { describe, expect, it } from 'vitest';
import {
  assertNavigationAllowed,
  isPrivateAddress,
  UrlPolicyError,
  validateUrlShape,
} from '../src/recorder/url-policy.js';
import { buildCandidates, isGeneratedId, pickLocator, specFromCandidate, specToExpression } from '../src/recorder/locator.js';
import { serializeRecording } from '../src/recorder/serializer.js';
import { validateWorkflowFull } from '@uap/workflow-schema';
import type { PageCaptureEvent, RecordedStep } from '../src/recorder/types.js';

const POLICY_PUBLIC = { allowPrivate: false, allowlist: [] as string[] };
const POLICY_PRIVATE = { allowPrivate: true, allowlist: [] as string[] };

describe('URL validation', () => {
  it('accepts http and https', () => {
    expect(validateUrlShape('https://example.com/a?b=1').protocol).toBe('https:');
    expect(validateUrlShape('http://example.com').protocol).toBe('http:');
  });

  it('rejects non-http schemes', () => {
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://x', 'data:text/html,x', 'chrome://settings']) {
      expect(() => validateUrlShape(bad)).toThrow(UrlPolicyError);
    }
  });

  it('rejects malformed URLs and embedded credentials', () => {
    expect(() => validateUrlShape('not a url')).toThrow(UrlPolicyError);
    expect(() => validateUrlShape('https://user:pass@example.com')).toThrow(/credentials/);
  });

  it('classifies private addresses', () => {
    expect(isPrivateAddress('127.0.0.1')).toBe(true);
    expect(isPrivateAddress('10.1.2.3')).toBe(true);
    expect(isPrivateAddress('192.168.1.1')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true); // cloud metadata
    expect(isPrivateAddress('172.16.0.1')).toBe(true);
    expect(isPrivateAddress('93.184.216.34')).toBe(false);
    expect(isPrivateAddress('::1')).toBe(true);
  });

  it('blocks private hosts when allowPrivate=false', async () => {
    await expect(assertNavigationAllowed('http://127.0.0.1:8080/', POLICY_PUBLIC)).rejects.toThrow(/private/);
    await expect(assertNavigationAllowed('http://localhost/', POLICY_PUBLIC)).rejects.toThrow(/blocked/);
    await expect(assertNavigationAllowed('http://169.254.169.254/latest/meta-data/', POLICY_PUBLIC)).rejects.toThrow(/private/);
    await expect(assertNavigationAllowed('http://192.168.0.10/', POLICY_PUBLIC)).rejects.toThrow(/private/);
  });

  it('allows private hosts when allowPrivate=true (dev mode)', async () => {
    const url = await assertNavigationAllowed('http://127.0.0.1:9999/path', POLICY_PRIVATE);
    expect(url.hostname).toBe('127.0.0.1');
  });

  it('enforces the egress allowlist', async () => {
    // allowlist is checked BEFORE DNS — non-allowlisted hosts never resolve
    const policy = { allowPrivate: false, allowlist: ['example.com'] };
    await expect(assertNavigationAllowed('https://evil.not-allowed.test/', policy)).rejects.toThrow(/allowlist/);
    const ok = await assertNavigationAllowed('https://example.com/v1', policy);
    expect(ok.hostname).toBe('example.com');
  });
});

// ---------------------------------------------------------------------------

function captureEvent(overrides: Partial<PageCaptureEvent>): PageCaptureEvent {
  return {
    kind: 'click',
    at: Date.now(),
    label: 'Login',
    tag: 'button',
    attrs: { role: 'button' },
    text: 'Login',
    cssPath: 'body > div > button',
    targetKey: 'c:body > div > button',
    ...overrides,
  };
}

describe('locator generation', () => {
  it('prefers role+name when available', () => {
    const cands = buildCandidates(captureEvent({ attrs: { role: 'button', id: 'login-btn' }, text: 'Login' }));
    expect(cands[0]!.strategy).toBe('role');
    expect(cands[0]!.expression).toContain('role=button');
    expect(cands[0]!.expression).toContain('Login');
  });

  it('generates placeholder candidates for inputs', () => {
    const cands = buildCandidates(
      captureEvent({ kind: 'fill', tag: 'input', label: 'Email', text: '', attrs: { role: 'textbox', placeholder: 'Enter email' }, inputType: 'email' }),
    );
    expect(cands.some((c) => c.strategy === 'placeholder' && c.expression === 'Enter email')).toBe(true);
    // placeholder is NOT a label — getByLabel would not match it
    expect(cands.some((c) => c.strategy === 'label')).toBe(false);
  });

  it('generates label candidates when a real label/aria-label exists', () => {
    const cands = buildCandidates(
      captureEvent({
        kind: 'fill',
        tag: 'input',
        label: 'Email',
        text: '',
        attrs: { role: 'textbox', 'aria-label': 'Email address', placeholder: 'Enter email' },
        inputType: 'text',
      }),
    );
    expect(cands.some((c) => c.strategy === 'label' && c.expression === 'Email address')).toBe(true);
    expect(cands.some((c) => c.strategy === 'placeholder' && c.expression === 'Enter email')).toBe(true);
  });

  it('uses stable test ids', () => {
    const cands = buildCandidates(captureEvent({ attrs: { role: 'button', 'data-testid': 'submit-button' }, text: 'Go' }));
    expect(cands.some((c) => c.strategy === 'testid' && c.expression === 'submit-button')).toBe(true);
  });

  it('rejects generated ids as stable identifiers', () => {
    expect(isGeneratedId(':r1:')).toBe(true);
    expect(isGeneratedId('react-select-3-input')).toBe(false);
    expect(isGeneratedId('')).toBe(true);
    expect(isGeneratedId('f3a2b1c9-1234-4abc-9def-000000000000')).toBe(true);
    expect(isGeneratedId('login-form')).toBe(false);
  });

  it('always ends with a css fallback', () => {
    const cands = buildCandidates(captureEvent({ attrs: {}, text: '', label: 'mystery' }));
    expect(cands[cands.length - 1]!.strategy).toBe('css');
    expect(cands[cands.length - 1]!.expression).toBe('body > div > button');
  });

  it('picks the first unique candidate as high confidence', () => {
    const cands = buildCandidates(captureEvent({ attrs: { role: 'button' }, text: 'Login' }));
    cands[0]!.matches = 1;
    const picked = pickLocator(cands);
    expect(picked.status).toBe('unique');
    expect(picked.confidence).toBe('high');
    expect(picked.locator.strategy).toBe('role');
  });

  it('reports ambiguous locators instead of claiming uniqueness', () => {
    const cands = buildCandidates(captureEvent({ attrs: { role: 'button' }, text: 'Save' }));
    for (const c of cands) c.matches = c.strategy === 'role' ? 3 : 0;
    const picked = pickLocator(cands);
    expect(picked.status).toBe('ambiguous');
    expect(picked.confidence).toBe('low');
    expect(picked.warnings.join(' ')).toMatch(/ambiguous/);
  });

  it('falls back to unverified when nothing matches', () => {
    const cands = buildCandidates(captureEvent({ attrs: {}, text: '' }));
    for (const c of cands) c.matches = 0;
    const picked = pickLocator(cands);
    expect(picked.status).toBe('unverified');
    expect(picked.confidence).toBe('low');
  });

  it('round-trips spec → expression → spec for role locators', () => {
    const spec = { strategy: 'role' as const, role: 'button', name: 'Log "in"' };
    const expr = specToExpression(spec);
    const back = specFromCandidate({ strategy: 'role', expression: expr, matches: 1 });
    expect(back.role).toBe('button');
    expect(back.name).toBe('Log "in"');
  });
});

// ---------------------------------------------------------------------------

function sampleSteps(): RecordedStep[] {
  return [
    {
      id: 'step_1',
      action: 'navigate',
      element: 'Homepage',
      locator: { strategy: 'css', value: 'body' },
      locatorStatus: 'unique',
      locatorConfidence: 'low',
      url: 'https://example.com',
      enabled: true,
      idempotency: 'idempotent',
      capturedAt: new Date().toISOString(),
    },
    {
      id: 'step_2',
      action: 'click',
      element: 'Login',
      locator: { strategy: 'role', role: 'button', name: 'Login' },
      locatorStatus: 'unique',
      locatorConfidence: 'high',
      enabled: true,
      idempotency: 'non-idempotent',
      capturedAt: new Date().toISOString(),
    },
    {
      id: 'step_3',
      action: 'fill',
      element: 'Password',
      locator: { strategy: 'label', name: 'Password' },
      locatorStatus: 'unique',
      locatorConfidence: 'high',
      value: '',
      sensitive: true,
      enabled: true,
      idempotency: 'idempotent',
      capturedAt: new Date().toISOString(),
    },
    {
      id: 'step_4',
      action: 'click',
      element: 'Disabled thing',
      locator: { strategy: 'css', value: '#nope' },
      locatorStatus: 'unique',
      locatorConfidence: 'low',
      enabled: false,
      idempotency: 'non-idempotent',
      capturedAt: new Date().toISOString(),
    },
  ];
}

describe('workflow serialization', () => {
  it('produces a schema-valid UAP workflow', () => {
    const wf = serializeRecording(sampleSteps(), { workflowId: 'rec_test_wf', name: 'Recorded test' });
    const result = validateWorkflowFull(wf, []);
    expect(result.valid).toBe(true);
    expect(wf.schemaVersion).toBe(1);
    expect(wf.id).toBe('rec_test_wf');
    expect(wf.environments).toEqual(['dev']);
  });

  it('maps actions to native browser operations and skips disabled steps', () => {
    const wf = serializeRecording(sampleSteps(), { workflowId: 'rec_test_wf', name: 'Recorded test' });
    expect(wf.steps).toHaveLength(3); // step_4 disabled
    expect(wf.steps[0]!.operation).toBe('browser.navigate');
    expect(wf.steps[1]!.operation).toBe('browser.click');
    expect(wf.steps[2]!.operation).toBe('browser.fill');
    expect(wf.steps.every((s) => s.type === 'browser')).toBe(true);
  });

  it('preserves structured locators in inputs', () => {
    const wf = serializeRecording(sampleSteps(), { workflowId: 'rec_test_wf', name: 'Recorded test' });
    const click = wf.steps[1]!;
    expect(click.inputs?.locator).toEqual({ strategy: 'role', role: 'button', name: 'Login' });
    expect(click.idempotency).toBe('non-idempotent'); // clicks are not blind-retried
  });

  it('never persists sensitive values', () => {
    const steps = sampleSteps();
    steps[2]!.value = 'hunter2-secret';
    const wf = serializeRecording(steps, { workflowId: 'rec_test_wf', name: 'Recorded test' });
    const fill = wf.steps[2]!;
    expect(fill.inputs?.value).toBe('');
    expect(fill.inputs?.sensitive).toBe(true);
    expect(JSON.stringify(wf)).not.toContain('hunter2-secret');
  });

  it('generates unique schema-safe step ids', () => {
    const steps = [sampleSteps()[1]!, sampleSteps()[1]!, sampleSteps()[1]!].map((s, i) => ({ ...s, id: `dup_${i}` }));
    const wf = serializeRecording(steps, { workflowId: 'rec_test_wf', name: 'Recorded test' });
    const ids = wf.steps.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
  });

  it('carries assertions through to step validation', () => {
    const steps = sampleSteps();
    steps[1]!.validation = [{ id: 'a1', expression: 'exists(steps.step_2.output)', message: 'click must produce output' }];
    const wf = serializeRecording(steps, { workflowId: 'rec_test_wf', name: 'Recorded test' });
    expect(wf.steps[1]!.validation).toHaveLength(1);
    expect(validateWorkflowFull(wf, []).valid).toBe(true);
  });
});
