import { AdapterError, type AdapterResult, type AutomationAdapter, type ExecutionContext } from './types.js';

/**
 * Browser automation adapter.
 *
 * Primary engine: Playwright (Chromium/Chrome/Edge/Firefox/WebKit).
 * If Playwright is not installed, the adapter runs in MOCK mode so the
 * platform remains fully functional in development and CI without browsers.
 *
 * The mock keeps a small in-memory page model so recorded-style workflows
 * can be dry-run end-to-end.
 *
 * Playwright is loaded dynamically via `import('playwright')` so it stays an
 * optional dependency; structural types below avoid a hard compile-time dep.
 */

interface MockPage {
  url: string;
  title: string;
  fields: Record<string, string>;
  text: Record<string, string>;
  clicked: string[];
}

const mockPages = new Map<string, MockPage>();

/** Minimal structural view of Playwright's API we rely on. */
interface PwPage {
  goto(url: string, opts?: unknown): Promise<{ status(): number | null } | null>;
  click(sel: string, opts?: unknown): Promise<void>;
  fill(sel: string, value: string, opts?: unknown): Promise<void>;
  selectOption(sel: string, value: string): Promise<void>;
  check(sel: string): Promise<void>;
  uncheck(sel: string): Promise<void>;
  textContent(sel: string, opts?: unknown): Promise<string | null>;
  getAttribute(sel: string, attr: string): Promise<string | null>;
  press(sel: string, key: string): Promise<void>;
  waitForSelector(sel: string, opts?: unknown): Promise<unknown>;
  waitForURL(pred: (url: { href: string }) => boolean, opts?: unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(opts?: unknown): Promise<Buffer>;
  setInputFiles(sel: string, path: string): Promise<void>;
  url(): string;
  title(): Promise<string>;
}
interface PwContext {
  newPage(): Promise<PwPage>;
}
interface PwBrowser {
  newContext(): Promise<PwContext>;
  close(): Promise<void>;
}
interface PwBrowserType {
  launch(opts?: unknown): Promise<PwBrowser>;
}
interface PwModule {
  chromium: PwBrowserType;
  firefox: PwBrowserType;
  webkit: PwBrowserType;
}

let playwrightPromise: Promise<PwModule | null> | null = null;

async function loadPlaywright(): Promise<PwModule | null> {
  if (!playwrightPromise) {
    // Non-literal specifier keeps 'playwright' optional for the compiler.
    const spec = 'playwright';
    playwrightPromise = import(spec)
      .then((m) => m as unknown as PwModule)
      .catch(() => null);
  }
  return playwrightPromise;
}

export class BrowserAdapter implements AutomationAdapter {
  readonly type = 'browser';

  operations(): string[] {
    return [
      'browser.navigate', 'browser.click', 'browser.fill', 'browser.select',
      'browser.check', 'browser.getText', 'browser.getAttribute', 'browser.press',
      'browser.screenshot', 'browser.waitFor', 'browser.upload', 'browser.extract',
    ];
  }

  async execute(req: { operation: string; inputs: Record<string, unknown> }, ctx: ExecutionContext): Promise<AdapterResult> {
    const pw = await loadPlaywright();
    if (!pw) return this.mockExecute(req, ctx);
    return this.realExecute(pw, req, ctx);
  }

  // -------------------------------------------------------------------------
  // Mock mode
  // -------------------------------------------------------------------------

  private async mockExecute(req: { operation: string; inputs: Record<string, unknown> }, ctx: ExecutionContext): Promise<AdapterResult> {
    const page = this.mockPage(ctx);
    const { operation, inputs } = req;
    const t0 = Date.now();
    switch (operation) {
      case 'browser.navigate': {
        page.url = String(inputs.url ?? '/');
        page.title = `Mock: ${page.url}`;
        return { output: { url: page.url, title: page.title, mock: true }, metrics: { durationMs: Date.now() - t0 } };
      }
      case 'browser.fill': {
        const sel = String(inputs.selector ?? '');
        const value = String(inputs.value ?? '');
        page.fields[sel] = value;
        return { output: { selector: sel, filled: true, mock: true }, metrics: { durationMs: Date.now() - t0 } };
      }
      case 'browser.click': {
        const sel = String(inputs.selector ?? '');
        page.clicked.push(sel);
        return { output: { selector: sel, clicked: true, mock: true }, metrics: { durationMs: Date.now() - t0 } };
      }
      case 'browser.select':
      case 'browser.check': {
        const sel = String(inputs.selector ?? '');
        page.fields[sel] = String(inputs.value ?? inputs.checked ?? 'true');
        return { output: { selector: sel, applied: true, mock: true }, metrics: { durationMs: Date.now() - t0 } };
      }
      case 'browser.getText': {
        const sel = String(inputs.selector ?? '');
        const value = page.text[sel] ?? page.fields[sel] ?? '';
        return { output: { selector: sel, text: value, mock: true }, metrics: { durationMs: Date.now() - t0 } };
      }
      case 'browser.getAttribute': {
        return { output: { value: '', mock: true }, metrics: { durationMs: Date.now() - t0 } };
      }
      case 'browser.extract': {
        return { output: { fields: { ...page.fields }, mock: true }, metrics: { durationMs: Date.now() - t0 } };
      }
      case 'browser.screenshot':
        return { output: { skipped: true, reason: 'mock mode', mock: true }, metrics: { durationMs: Date.now() - t0 } };
      case 'browser.waitFor':
      case 'browser.press':
      case 'browser.upload':
        return { output: { ok: true, mock: true }, metrics: { durationMs: Date.now() - t0 } };
      default:
        throw new AdapterError({ classification: 'config', retryable: false, message: `Unknown browser operation ${operation}` });
    }
  }

  private mockPage(ctx: ExecutionContext): MockPage {
    const key = `${ctx.executionId}:${ctx.app?.applicationId ?? 'default'}`;
    let page = mockPages.get(key);
    if (!page) {
      page = { url: 'about:blank', title: '', fields: {}, text: {}, clicked: [] };
      mockPages.set(key, page);
    }
    return page;
  }

  // -------------------------------------------------------------------------
  // Playwright mode
  // -------------------------------------------------------------------------

  private async realExecute(
    pw: PwModule,
    req: { operation: string; inputs: Record<string, unknown> },
    ctx: ExecutionContext,
  ): Promise<AdapterResult> {
    const inputs = req.inputs;
    const browserType = String(inputs.browser ?? ctx.app?.config.browser ?? 'chromium');
    const headless = inputs.headless !== false;
    const t0 = Date.now();

    const sessionKey = `browser:${ctx.executionId}:${ctx.app?.applicationId ?? 'default'}`;
    const store = browserSessions;

    let session = store.get(sessionKey);
    if (!session) {
      const launcher =
        browserType === 'firefox' ? pw.firefox :
        browserType === 'webkit' ? pw.webkit :
        pw.chromium;
      const browser = await launcher.launch({ headless });
      const context = await browser.newContext();
      const page = await context.newPage();
      session = { browser, page };
      store.set(sessionKey, session);
    }
    const page = session.page;

    try {
      switch (req.operation) {
        case 'browser.navigate': {
          const res = await page.goto(String(inputs.url), { waitUntil: 'domcontentloaded', timeout: Number(inputs.timeoutMs ?? 30000) });
          return { output: { url: page.url(), title: await page.title(), status: res?.status() ?? null }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.click': {
          await page.click(String(inputs.selector), { timeout: Number(inputs.timeoutMs ?? 10000) });
          return { output: { clicked: true }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.fill': {
          await page.fill(String(inputs.selector), String(inputs.value ?? ''), { timeout: Number(inputs.timeoutMs ?? 10000) });
          return { output: { filled: true }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.select': {
          await page.selectOption(String(inputs.selector), String(inputs.value));
          return { output: { selected: true }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.check': {
          const sel = String(inputs.selector);
          if (inputs.checked === false) await page.uncheck(sel);
          else await page.check(sel);
          return { output: { checked: inputs.checked !== false }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.getText': {
          const text = await page.textContent(String(inputs.selector), { timeout: Number(inputs.timeoutMs ?? 10000) });
          return { output: { text: (text ?? '').trim() }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.getAttribute': {
          const value = await page.getAttribute(String(inputs.selector), String(inputs.attribute));
          return { output: { value }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.press': {
          await page.press(String(inputs.selector ?? 'body'), String(inputs.key ?? 'Enter'));
          return { output: { pressed: true }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.waitFor': {
          const timeout = Number(inputs.timeoutMs ?? 15000);
          if (inputs.selector) await page.waitForSelector(String(inputs.selector), { timeout });
          else if (inputs.urlContains) {
            const needle = String(inputs.urlContains);
            await page.waitForURL((u) => u.href.includes(needle), { timeout });
          } else await page.waitForTimeout(Math.min(timeout, 1000));
          return { output: { waited: true }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.screenshot': {
          const target = String(inputs.path ?? `screenshots/${ctx.executionId}-${Date.now()}.png`);
          const buf = await page.screenshot({ fullPage: inputs.fullPage === true });
          const fs = await import('node:fs/promises');
          const path = await import('node:path');
          const root = path.resolve(process.cwd(), process.env.UAP_FILE_ROOT ?? './data/files');
          const abs = path.resolve(root, target);
          if (!abs.startsWith(root)) throw new Error('screenshot path escapes file root');
          await fs.mkdir(path.dirname(abs), { recursive: true });
          await fs.writeFile(abs, buf);
          return { output: { path: target, bytes: buf.length }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.upload': {
          await page.setInputFiles(String(inputs.selector), String(inputs.filePath));
          return { output: { uploaded: true }, metrics: { durationMs: Date.now() - t0 } };
        }
        case 'browser.extract': {
          const spec = (inputs.fields ?? {}) as Record<string, { selector: string; attribute?: string }>;
          const out: Record<string, unknown> = {};
          for (const [key, def] of Object.entries(spec)) {
            if (def.attribute) out[key] = await page.getAttribute(def.selector, def.attribute);
            else out[key] = (await page.textContent(def.selector))?.trim() ?? null;
          }
          return { output: { fields: out }, metrics: { durationMs: Date.now() - t0 } };
        }
        default:
          throw new AdapterError({ classification: 'config', retryable: false, message: `Unknown browser operation ${req.operation}` });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.signal.aborted) throw err;
      throw new AdapterError({
        classification: 'browser',
        retryable: /timeout|detached|retry/i.test(msg),
        message: msg,
      });
    }
  }
}

interface BrowserSession {
  browser: PwBrowser;
  page: PwPage;
}

const browserSessions = new Map<string, BrowserSession>();

/** Close all Playwright sessions for an execution (called on finish/cancel). */
export async function closeBrowserSessions(executionId: string): Promise<void> {
  for (const [key, session] of browserSessions) {
    if (key.includes(executionId)) {
      try {
        await session.browser.close();
      } catch {
        /* already closed */
      }
      browserSessions.delete(key);
    }
  }
}
