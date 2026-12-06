/**
 * Locator generation engine.
 *
 * Takes the attribute snapshot collected live in the page (while the element
 * existed) and produces candidate locators in the required priority order.
 * Candidates are VALIDATED against the live page (count of matches) before
 * any locator is claimed unique — see validateCandidates().
 *
 * Pure logic here (unit-testable without a browser); page validation lives
 * in service.ts which holds the Playwright page.
 */

import type { LocatorCandidate, LocatorSpec, PageCaptureEvent } from './types.js';

export interface GeneratedLocator {
  locator: LocatorSpec;
  status: 'unique' | 'ambiguous' | 'unverified';
  confidence: 'high' | 'medium' | 'low';
  candidates: LocatorCandidate[];
  warnings: string[];
}

const TESTID_ATTRS = ['data-testid', 'data-test', 'data-qa', 'data-cy'];

/** Attributes that look auto-generated and make poor locators. */
export function isGeneratedId(id: string): boolean {
  if (!id) return true;
  // React :r1:, angular ng-*, hash-like, numeric-only, uuid-ish
  if (/^:r[0-9a-z]+:$/i.test(id)) return true;
  if (/^ng-/.test(id)) return true;
  if (/^[0-9]+$/.test(id)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return true;
  if (/^[0-9a-f]{16,}$/i.test(id)) return true;
  if (id.length > 40) return true;
  return false;
}

function cssEscapeValue(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Build ordered candidate list from a capture event (no page access).
 * Order: role → label → placeholder → text → testid → stable attrs → css.
 */
export function buildCandidates(ev: PageCaptureEvent): LocatorCandidate[] {
  const a = ev.attrs ?? {};
  const out: LocatorCandidate[] = [];
  const push = (strategy: LocatorCandidate['strategy'], expression: string) => {
    if (!expression) return;
    if (out.some((c) => c.strategy === strategy && c.expression === expression)) return;
    out.push({ strategy, expression, matches: -1 });
  };

  const role = a.role;
  const name = (ev.text || a['aria-label'] || a.placeholder || a.title || ev.label || '').trim();

  // 1. Accessible role + accessible name
  if (role && name && name.length <= 80) {
    push('role', `role=${role}[name=${cssEscapeValue(name)}]`);
  }

  // 2. Label (for form controls)
  const label = a.for ? labelFromFor(a.for) : a['aria-label'];
  if (label) push('label', label);
  else if (ev.tag === 'input' || ev.tag === 'textarea' || ev.tag === 'select') {
    if (name && !roleIsNativeText(role, ev.inputType)) push('label', name);
  }

  // 3. Placeholder
  if (a.placeholder) push('placeholder', a.placeholder);

  // 4. Text (links / buttons where appropriate)
  if ((ev.tag === 'a' || ev.tag === 'button' || role === 'button' || role === 'link') && ev.text) {
    push('text', ev.text.trim().slice(0, 80));
  }

  // 5. Stable test ids
  for (const attr of TESTID_ATTRS) {
    if (a[attr]) {
      push('testid', a[attr]);
      break;
    }
  }

  // 6. Stable attributes: name= for controls, id if not generated
  if (ev.tag === 'input' || ev.tag === 'textarea' || ev.tag === 'select') {
    if (a.name) push('css', `${ev.tag}[name=${cssEscapeValue(a.name)}]`);
  }
  if (a.id && !isGeneratedId(a.id)) {
    push('css', `#${cssEscapeValue(a.id).slice(1, -1)}`);
  }
  if (ev.tag === 'a' && a.href && !a.href.startsWith('javascript:')) {
    const href = a.href.split('#')[0] ?? a.href;
    if (href && href.length < 120) push('css', `a[href=${cssEscapeValue(href)}]`);
  }

  // 7. CSS fallback (computed while element was live)
  if (ev.cssPath) push('css', ev.cssPath);

  return out;
}

function labelFromFor(forId: string): string | null {
  // We only have the `for` id here; the actual label text lives in the DOM.
  // Express as an id selector on the control — resolved via css strategy by
  // the caller when label text is unknown.
  if (isGeneratedId(forId)) return null;
  return null; // id selector handled below via css id candidate
}

function roleIsNativeText(role: string | undefined, inputType: string | undefined): boolean {
  if (role === 'textbox' || role === 'searchbox') return true;
  if (inputType === 'password' || inputType === 'email') return true;
  return false;
}

/** Confidence heuristics given which strategy won and match counts. */
export function scoreLocator(
  winner: LocatorCandidate,
  all: LocatorCandidate[],
): { confidence: 'high' | 'medium' | 'low'; warnings: string[] } {
  const warnings: string[] = [];
  let confidence: 'high' | 'medium' | 'low';

  switch (winner.strategy) {
    case 'role':
    case 'label':
    case 'testid':
      confidence = 'high';
      break;
    case 'placeholder':
    case 'text':
      confidence = 'medium';
      break;
    default:
      confidence = 'low';
      warnings.push('CSS fallback locator may break when the page structure changes');
  }

  if (winner.matches > 1) {
    confidence = 'low';
    warnings.push(`Locator matches ${winner.matches} elements — ambiguous`);
  }
  if (winner.strategy === 'css' && winner.expression.includes(':nth-of-type')) {
    warnings.push('Positional (:nth-of-type) selectors are fragile');
  }
  if (all.every((c) => c.matches === 0)) {
    warnings.push('No candidate matched the live page — element may have moved');
  }
  return { confidence, warnings };
}

/**
 * Merge validation results (match counts, in candidate order) and pick the
 * first candidate with exactly one match. Falls back to the best ambiguous
 * candidate (reported as ambiguous, never claimed unique).
 */
export function pickLocator(candidates: LocatorCandidate[]): GeneratedLocator {
  if (candidates.length === 0) {
    return {
      locator: { strategy: 'css', value: 'body' },
      status: 'unverified',
      confidence: 'low',
      candidates,
      warnings: ['No locator could be generated for this element'],
    };
  }

  const unique = candidates.find((c) => c.matches === 1);
  if (unique) {
    const { confidence, warnings } = scoreLocator(unique, candidates);
    return {
      locator: specFromCandidate(unique),
      status: 'unique',
      confidence,
      candidates,
      warnings,
    };
  }

  const ambiguous = candidates.find((c) => c.matches > 1);
  if (ambiguous) {
    const { confidence, warnings } = scoreLocator(ambiguous, candidates);
    return {
      locator: specFromCandidate(ambiguous),
      status: 'ambiguous',
      confidence: 'low',
      candidates,
      warnings,
    };
  }

  // Nothing validated (matches all -1 or 0): keep best-effort first candidate
  const fallback = candidates[0]!;
  return {
    locator: specFromCandidate(fallback),
    status: 'unverified',
    confidence: 'low',
    candidates,
    warnings: ['Locator not validated against the live page'],
  };
}

export function specFromCandidate(c: LocatorCandidate): LocatorSpec {
  switch (c.strategy) {
    case 'role': {
      // expression: role=button[name="Login"]
      const m = /^role=([a-z]+)(?:\[name=(.*)\])?$/.exec(c.expression);
      if (m) return { strategy: 'role', role: m[1], name: m[2] ? unquote(m[2]) : undefined };
      return { strategy: 'role', role: c.expression };
    }
    case 'label':
      return { strategy: 'label', name: c.expression };
    case 'placeholder':
      return { strategy: 'placeholder', value: c.expression };
    case 'text':
      return { strategy: 'text', value: c.expression, exact: false };
    case 'testid':
      return { strategy: 'testid', value: c.expression };
    case 'xpath':
      return { strategy: 'xpath', value: c.expression };
    default:
      return { strategy: 'css', value: c.expression };
  }
}

function unquote(s: string): string {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return s;
}

/** Convert a LocatorSpec into the candidate expression form used for counting. */
export function specToExpression(spec: LocatorSpec): string {
  switch (spec.strategy) {
    case 'role':
      return `role=${spec.role}${spec.name !== undefined ? `[name=${cssEscapeValue(spec.name)}]` : ''}`;
    case 'label':
      return `internal:label=${JSON.stringify(spec.name ?? '')}`;
    case 'placeholder':
      return `[placeholder=${cssEscapeValue(spec.value ?? spec.name ?? '')}]`;
    case 'text':
      return `text=${spec.exact ? '=' : ''}${spec.value ?? spec.name ?? ''}`;
    case 'testid':
      return `[data-testid=${cssEscapeValue(spec.value ?? '')}]`;
    case 'css':
      return String(spec.value);
    case 'xpath':
      return `xpath=${spec.value}`;
  }
}
