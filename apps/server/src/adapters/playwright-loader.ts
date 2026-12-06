/**
 * Shared optional Playwright loader used by the browser adapter and the
 * recorder service so browser management stays in one place.
 * The specifier is non-literal so TypeScript does not require playwright
 * as a compile-time dependency.
 */

/** Minimal structural view of the Playwright API UAP relies on. */
export interface PwPage {
  goto(url: string, opts?: unknown): Promise<{ status(): number | null } | null>;
  click(sel: string, opts?: unknown): Promise<void>;
  fill(sel: string, value: string, opts?: unknown): Promise<void>;
  selectOption(sel: string, value: string, opts?: unknown): Promise<void>;
  check(sel: string, opts?: unknown): Promise<void>;
  uncheck(sel: string, opts?: unknown): Promise<void>;
  textContent(sel: string, opts?: unknown): Promise<string | null>;
  getAttribute(sel: string, attr: string): Promise<string | null>;
  inputValue(sel: string, opts?: unknown): Promise<string>;
  press(sel: string, key: string, opts?: unknown): Promise<void>;
  waitForSelector(sel: string, opts?: unknown): Promise<unknown>;
  waitForURL(pred: (url: { href: string }) => boolean, opts?: unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  waitForLoadState(state?: string, opts?: unknown): Promise<void>;
  screenshot(opts?: unknown): Promise<Buffer>;
  setInputFiles(sel: string, path: string | string[], opts?: unknown): Promise<void>;
  locator(sel: string, opts?: unknown): PwLocator;
  frameLocator(sel: string): PwFrameLocator;
  getByRole(role: string, opts?: unknown): PwLocator;
  getByLabel(name: string, opts?: unknown): PwLocator;
  getByText(text: string, opts?: unknown): PwLocator;
  getByTestId(id: string): PwLocator;
  goBack(opts?: unknown): Promise<{ status(): number | null } | null>;
  goForward(opts?: unknown): Promise<{ status(): number | null } | null>;
  on(event: string, handler: (...args: unknown[]) => void): void;
  off(event: string, handler: (...args: unknown[]) => void): void;
  url(): string;
  title(): Promise<string>;
  evaluate<T>(fn: string | ((...args: unknown[]) => T), arg?: unknown): Promise<T>;
  close(opts?: unknown): Promise<void>;
}

export interface PwLocator {
  click(opts?: unknown): Promise<void>;
  fill(value: string, opts?: unknown): Promise<void>;
  selectOption(value: string, opts?: unknown): Promise<void>;
  check(opts?: unknown): Promise<void>;
  uncheck(opts?: unknown): Promise<void>;
  press(key: string, opts?: unknown): Promise<void>;
  setInputFiles(paths: string | string[], opts?: unknown): Promise<void>;
  count(): Promise<number>;
  first(): PwLocator;
  nth(i: number): PwLocator;
  textContent(opts?: unknown): Promise<string | null>;
  getAttribute(attr: string): Promise<string | null>;
  inputValue(opts?: unknown): Promise<string>;
  isVisible(opts?: unknown): Promise<boolean>;
  scrollIntoViewIfNeeded(opts?: unknown): Promise<void>;
  boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
}

export interface PwFrameLocator {
  locator(sel: string, opts?: unknown): PwLocator;
  getByRole(role: string, opts?: unknown): PwLocator;
  getByLabel(name: string, opts?: unknown): PwLocator;
  getByText(text: string, opts?: unknown): PwLocator;
  getByTestId(id: string): PwLocator;
}

export interface PwContext {
  newPage(): Promise<PwPage>;
  on(event: string, handler: (...args: unknown[]) => void): void;
  exposeBinding(name: string, fn: (...args: unknown[]) => unknown): Promise<void>;
  addInitScript(script: unknown): Promise<void>;
  route(url: string | RegExp | ((url: URL) => boolean), handler: (route: unknown) => Promise<void> | void): Promise<void>;
  close(opts?: unknown): Promise<void>;
  pages(): PwPage[];
}

export interface PwBrowser {
  newContext(opts?: unknown): Promise<PwContext>;
  close(): Promise<void>;
}

export interface PwBrowserType {
  launch(opts?: unknown): Promise<PwBrowser>;
}

export interface PwModule {
  chromium: PwBrowserType;
  firefox: PwBrowserType;
  webkit: PwBrowserType;
}

let playwrightPromise: Promise<PwModule | null> | null = null;

/** Load Playwright once; resolves null when the optional dependency is absent. */
export function loadPlaywright(): Promise<PwModule | null> {
  if (!playwrightPromise) {
    const spec = 'playwright';
    playwrightPromise = import(spec)
      .then((m) => m as unknown as PwModule)
      .catch(() => null);
  }
  return playwrightPromise;
}

/**
 * Resolve a step's locator input to a Playwright locator.
 * Accepts either the legacy `selector` string or a structured `locator`
 * produced by the browser recorder.
 */
export interface LocatorSpec {
  strategy: 'role' | 'label' | 'placeholder' | 'text' | 'testid' | 'css' | 'xpath';
  role?: string;
  name?: string;
  value?: string;
  exact?: boolean;
  frame?: string;
}

export function resolveLocatorOn(page: PwPage, inputs: Record<string, unknown>): { locator: PwLocator; expr: string } {
  const frameSel = inputs.frame as string | undefined;
  const root: { locator(sel: string, opts?: unknown): PwLocator } = frameSel
    ? page.frameLocator(frameSel)
    : page;

  const spec = inputs.locator as LocatorSpec | undefined;
  if (!spec) {
    const selector = String(inputs.selector ?? '');
    if (!selector) throw new Error('browser step requires inputs.selector or inputs.locator');
    return { locator: root.locator(selector), expr: selector };
  }

  switch (spec.strategy) {
    case 'role': {
      const opts: Record<string, unknown> = {};
      if (spec.name !== undefined) opts.name = spec.name;
      if (spec.exact !== undefined) opts.exact = spec.exact;
      const expr = `role=${spec.role}${spec.name !== undefined ? `[name="${spec.name}"]` : ''}`;
      return { locator: root.locator(`role=${spec.role}`, opts), expr };
    }
    case 'label':
      return { locator: root.locator(`internal:label=${JSON.stringify(spec.name ?? '')}`), expr: `label=${spec.name}` };
    case 'placeholder':
      return { locator: root.locator(`[placeholder=${cssQuote(spec.value ?? spec.name ?? '')}]`), expr: `placeholder=${spec.value ?? spec.name}` };
    case 'text':
      return { locator: root.locator(`text=${spec.exact ? '=' : ''}${spec.value ?? spec.name ?? ''}`), expr: `text=${spec.value ?? spec.name}` };
    case 'testid':
      return { locator: root.locator(`[data-testid=${cssQuote(spec.value ?? '')}]`), expr: `data-testid=${spec.value}` };
    case 'css':
      return { locator: root.locator(String(spec.value)), expr: String(spec.value) };
    case 'xpath':
      return { locator: root.locator(`xpath=${String(spec.value)}`), expr: `xpath=${spec.value}` };
    default:
      throw new Error(`Unknown locator strategy: ${(spec as { strategy: string }).strategy}`);
  }
}

function cssQuote(s: string): string {
  if (s.includes('"') && !s.includes("'")) return `'${s}'`;
  return `"${s.replace(/"/g, '\\"')}"`;
}
