import {
  AdapterError,
  assertEgressAllowed,
  type AdapterResult,
  type AutomationAdapter,
  type ExecutionContext,
} from './types.js';

/**
 * REST/SOAP-over-HTTP API adapter built on global fetch.
 * Supports chaining, templated inputs, status validation, JSON extraction.
 */
export class ApiAdapter implements AutomationAdapter {
  readonly type = 'api';

  operations(): string[] {
    return ['http.request', 'http.poll'];
  }

  async execute(
    req: { operation: string; inputs: Record<string, unknown> },
    ctx: ExecutionContext,
  ): Promise<AdapterResult> {
    if (req.operation === 'http.poll') return this.poll(req.inputs, ctx);
    return this.request(req.inputs, ctx);
  }

  private async request(inputs: Record<string, unknown>, ctx: ExecutionContext): Promise<AdapterResult> {
    const method = String(inputs.method ?? 'GET').toUpperCase();
    let url = String(inputs.url ?? inputs.path ?? '');
    if (!url) {
      throw new AdapterError({ classification: 'config', retryable: false, message: 'http.request requires url or path' });
    }
    if (ctx.app?.baseUrl && !/^https?:\/\//i.test(url)) {
      url = ctx.app.baseUrl.replace(/\/$/, '') + (url.startsWith('/') ? url : `/${url}`);
    }
    assertEgressAllowed(url, ctx.egressAllowlist);

    const headers: Record<string, string> = {};
    const rawHeaders = inputs.headers;
    if (rawHeaders && typeof rawHeaders === 'object') {
      for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
        headers[k] = String(v);
      }
    }
    // Attach secret-based auth if configured on the application
    if (ctx.app) {
      const authType = String(ctx.app.config.authType ?? '');
      if (authType === 'bearer' && ctx.app.secrets.token) {
        headers['authorization'] ??= `Bearer ${ctx.app.secrets.token}`;
      } else if (authType === 'api_key' && ctx.app.secrets.apiKey) {
        const headerName = String(ctx.app.config.apiKeyHeader ?? 'x-api-key');
        headers[headerName] ??= ctx.app.secrets.apiKey;
      } else if (authType === 'basic' && ctx.app.secrets.username && ctx.app.secrets.password) {
        const b64 = Buffer.from(`${ctx.app.secrets.username}:${ctx.app.secrets.password}`).toString('base64');
        headers['authorization'] ??= `Basic ${b64}`;
      }
    }

    const init: RequestInit = { method, headers, signal: ctx.signal };
    if (method !== 'GET' && method !== 'HEAD' && inputs.body !== undefined) {
      if (typeof inputs.body === 'string') {
        init.body = inputs.body;
      } else {
        headers['content-type'] ??= 'application/json';
        init.body = JSON.stringify(inputs.body);
      }
    }

    const timeoutMs = Number(inputs.timeoutMs ?? 30000);
    const started = Date.now();
    let res: Response;
    try {
      res = await fetchWithTimeout(url, init, timeoutMs, ctx.signal);
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = /timeout|abort/i.test(msg);
      throw new AdapterError({
        classification: isTimeout ? 'timeout' : 'network',
        retryable: true,
        message: `${method} ${redactUrl(url)} failed: ${msg}`,
      });
    }

    const durationMs = Date.now() - started;
    const text = await res.text();
    let parsed: unknown = text;
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('json') || (text.startsWith('{') || text.startsWith('['))) {
      try {
        parsed = JSON.parse(text);
      } catch {
        /* keep text */
      }
    }

    const expected = inputs.expectStatus;
    if (expected !== undefined) {
      const expectedList = Array.isArray(expected) ? expected.map(Number) : [Number(expected)];
      if (!expectedList.includes(res.status)) {
        throw new AdapterError({
          classification: res.status === 401 || res.status === 403 ? 'auth' : 'api',
          retryable: res.status >= 500 || res.status === 429,
          message: `Expected status ${expectedList.join('|')}, got ${res.status}`,
          details: { body: truncate(text, 2000) },
        });
      }
    } else if (!res.ok) {
      throw new AdapterError({
        classification: res.status === 401 || res.status === 403 ? 'auth' : 'api',
        retryable: res.status >= 500 || res.status === 429,
        message: `HTTP ${res.status} from ${redactUrl(url)}`,
        details: { body: truncate(text, 2000) },
      });
    }

    // Optional extraction: dot-path into parsed response
    const extract = inputs.extract as Record<string, string> | undefined;
    const extracted: Record<string, unknown> = {};
    if (extract && typeof extract === 'object') {
      for (const [key, path] of Object.entries(extract)) {
        extracted[key] = getPath(parsed, path);
      }
    }

    return {
      output: {
        status: res.status,
        ok: res.ok,
        body: parsed,
        headers: Object.fromEntries(res.headers.entries()),
        extracted,
      },
      metrics: { durationMs, status: res.status },
    };
  }

  /** Poll until an expression-like path condition holds. Inputs:
   *  { url, method?, path?, expectStatus?, untilPath, untilEquals?, intervalMs, timeoutMs } */
  private async poll(inputs: Record<string, unknown>, ctx: ExecutionContext): Promise<AdapterResult> {
    const intervalMs = Number(inputs.intervalMs ?? 2000);
    const timeoutMs = Number(inputs.timeoutMs ?? 60000);
    const untilPath = String(inputs.untilPath ?? '');
    const untilEquals = inputs.untilEquals;
    const deadline = Date.now() + timeoutMs;
    let attempts = 0;
    let lastValue: unknown;

    while (Date.now() < deadline) {
      if (ctx.signal.aborted) throw new Error('cancelled');
      attempts++;
      const res = await this.request(inputs, ctx);
      const body = res.output.body;
      lastValue = untilPath ? getPath(body, untilPath) : body;
      const matched =
        untilEquals === undefined
          ? lastValue !== null && lastValue !== undefined && lastValue !== false
          : looseEqual(lastValue, untilEquals);
      if (matched) {
        return {
          output: { ...res.output, polled: { attempts, matched: true } },
          metrics: { attempts, durationMs: attempts * intervalMs },
        };
      }
      await sleep(intervalMs, ctx.signal);
    }
    throw new AdapterError({
      classification: 'timeout',
      retryable: true,
      message: `Poll timed out after ${attempts} attempts; last "${untilPath}" = ${JSON.stringify(lastValue)}`,
    });
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, outer: AbortSignal): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  const onOuter = () => ctrl.abort(outer.reason ?? new Error('cancelled'));
  outer.addEventListener('abort', onOuter, { once: true });
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', onOuter);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new Error('cancelled'));
      },
      { once: true },
    );
  });
}

function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur ?? null;
}

function looseEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return JSON.stringify(a) === JSON.stringify(b);
}

function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.search = '';
    return u.toString();
  } catch {
    return url;
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}
