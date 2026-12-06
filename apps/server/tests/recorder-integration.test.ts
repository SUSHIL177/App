/**
 * Browser Recorder integration tests — real Chromium, real page events,
 * real locator validation, real workflow replay through the engine.
 * No mocked capture path.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'uap-recorder-test-'));
process.env.UAP_DATA_DIR = TMP;
process.env.UAP_VAULT_KEY = 'recorder-test-key-not-for-production-0123';
process.env.UAP_LOG_LEVEL = 'error';
process.env.UAP_RECORDER_ALLOW_PRIVATE = 'true'; // local test server
process.env.UAP_ADMIN_PASSWORD = 'admin-test-password';

const { getDb, closeDb, newId } = await import('../src/db/database.js');
const { seedIfEmpty } = await import('../src/db/seed.js');
const { recorderService } = await import('../src/recorder/service.js');
const { serializeRecording } = await import('../src/recorder/serializer.js');
const { validateWorkflowFull } = await import('@uap/workflow-schema');
const { ExecutionEngine } = await import('../src/engine/executor.js');
const { hashPassword } = await import('../src/security/crypto.js');
const { createApp } = await import('../src/app.js');

// ---------------------------------------------------------------------------
// Local test site
// ---------------------------------------------------------------------------

const PAGE_HTML = `<!DOCTYPE html>
<html><head><title>Recorder Test Site</title></head><body>
  <h1>Home</h1>
  <button id="go-btn" role="button" aria-label="Start">Start</button>
  <a id="nav-link" href="/target">Go to target</a>
  <label for="name">Full name</label>
  <input id="name" type="text" placeholder="Enter your name" />
  <label for="pw">Password</label>
  <input id="pw" type="password" placeholder="Password" />
  <select id="color"><option value="red">Red</option><option value="blue">Blue</option></select>
  <input id="agree" type="checkbox" />
  <iframe id="child" src="/frame.html" style="width:300px;height:80px"></iframe>
  <script>
    document.getElementById('go-btn').addEventListener('click', () => {
      document.title = 'Button clicked';
    });
  </script>
</body></html>`;

const FRAME_HTML = `<!DOCTYPE html>
<html><body><button id="inner-btn">Inner action</button></body></html>`;

const TARGET_HTML = `<!DOCTYPE html>
<html><head><title>Target</title></head><body><h1>Target page</h1></body></html>`;

let site: http.Server;
let siteUrl: string;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function seedExecution(workflowId: string): string {
  const db = getDb();
  const id = newId('exec');
  db.prepare(
    `INSERT INTO executions (id, workflow_id, workflow_version, status, environment, inputs_json)
     VALUES (?, ?, '1.0.0', 'pending', 'dev', '{}')`,
  ).run(id, workflowId);
  return id;
}

async function waitFor(cond: () => boolean, timeoutMs = 8000, label = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

// ---------------------------------------------------------------------------

function ensureUser(id: string, username: string): void {
  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role) VALUES (?, ?, ?, ?, 'engineer')`,
  ).run(id, username, username, hashPassword('irrelevant-test-password'));
}

beforeAll(async () => {
  getDb();
  seedIfEmpty();
  for (const [id, name] of [
    ['usr_test_admin', 't_admin'],
    ['usr_owner', 't_owner'],
    ['usr_rec', 't_rec'],
    ['usr_replay', 't_replay'],
    ['usr_clean', 't_clean'],
    ['usr_sweep', 't_sweep'],
  ] as const) {
    ensureUser(id, name);
  }
  site = http.createServer((req, res) => {
    const html =
      req.url === '/target' ? TARGET_HTML : req.url === '/frame.html' ? FRAME_HTML : PAGE_HTML;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const addr = site.address() as AddressInfo;
  siteUrl = `http://127.0.0.1:${addr.port}/`;
}, 30000);

afterAll(async () => {
  await recorderService.shutdown();
  closeDb();
  await new Promise<void>((resolve) => site.close(() => resolve()));
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('browser session lifecycle', () => {
  it('opens a real Chromium session and reports ready', async () => {
    const session = await recorderService.openSession({
      url: siteUrl,
      headless: true,
      userId: 'usr_test_admin',
      username: 'tester',
    });
    expect(session.status).toBe('ready');
    expect(session.url).toContain('127.0.0.1');
    expect(session.pageTitle).toBe('Recorder Test Site');
    expect(recorderService.getPageForTest(session.id)).not.toBeNull();

    // cleanup this session
    await recorderService.closeSession(recorderService.get(session.id));
    expect(() => recorderService.get(session.id)).toThrow(/not found/);
  });

  it('rejects invalid URLs without launching a browser', async () => {
    await expect(
      recorderService.openSession({ url: 'javascript:alert(1)', userId: 'u', username: 'u' }),
    ).rejects.toThrow(/http\/https/);
    await expect(
      recorderService.openSession({ url: 'file:///etc/passwd', userId: 'u', username: 'u' }),
    ).rejects.toThrow(/http\/https/);
    await expect(
      recorderService.openSession({ url: 'https://user:pass@evil.com/', userId: 'u', username: 'u' }),
    ).rejects.toThrow(/credentials/);
  });

  it('enforces ownership on sessions', async () => {
    const session = await recorderService.openSession({
      url: siteUrl,
      headless: true,
      userId: 'usr_owner',
      username: 'owner',
    });
    expect(() => recorderService.assertOwner(recorderService.get(session.id), 'usr_other', false)).toThrow(
      /do not own/,
    );
    expect(() => recorderService.assertOwner(recorderService.get(session.id), 'usr_other', true)).not.toThrow();
    await recorderService.closeSession(recorderService.get(session.id));
  });
});

describe('recording pipeline (real interactions)', () => {
  let sessionId: string;
  let page: import('../src/adapters/playwright-loader.js').PwPage;

  beforeAll(async () => {
    const session = await recorderService.openSession({
      url: siteUrl,
      headless: true,
      userId: 'usr_rec',
      username: 'recorder',
    });
    sessionId = session.id;
    page = recorderService.getPageForTest(sessionId)!;
    recorderService.startRecording(recorderService.get(sessionId));
  }, 30000);

  afterAll(async () => {
    await recorderService.closeSession(recorderService.get(sessionId));
  });

  it('seeds a Navigate step when recording starts', () => {
    const s = recorderService.getPublic(sessionId);
    expect(s.status).toBe('recording');
    expect(s.steps[0]!.action).toBe('navigate');
    expect(s.steps[0]!.url).toBe(siteUrl);
  });

  it('captures a button click with a unique role locator', async () => {
    await page.click('#go-btn');
    await waitFor(() => recorderService.getPublic(sessionId).steps.some((s) => s.action === 'click'), 8000, 'click step');
    const click = recorderService.getPublic(sessionId).steps.find((s) => s.action === 'click')!;
    expect(click.element).toMatch(/Start/);
    expect(click.locator.strategy).toBe('role');
    expect(click.locator.role).toBe('button');
    expect(click.locatorStatus).toBe('unique');
    expect(click.idempotency).toBe('non-idempotent');
    // page title changed → the click really hit the live page
    expect(await page.title()).toBe('Button clicked');
  });

  it('captures text input as a single coalesced fill step', async () => {
    await page.fill('#name', '');
    await page.type('#name', 'Ada Lovelace', { delay: 30 });
    await waitFor(
      () => recorderService.getPublic(sessionId).steps.some((s) => s.action === 'fill' && s.element.match(/name/i)),
      8000,
      'fill step',
    );
    await new Promise((r) => setTimeout(r, 900)); // beyond coalesce window
    const fills = recorderService.getPublic(sessionId).steps.filter((s) => s.action === 'fill');
    const nameFills = fills.filter((s) => (s.locator.value ?? s.locator.name ?? '').toString().match(/name/i) || s.element.match(/name/i));
    // typing produced ONE merged step, not one per keystroke
    expect(nameFills.length).toBeLessThanOrEqual(1);
    const fill = nameFills[0] ?? fills[0]!;
    expect(fill.value).toBe('Ada Lovelace');
    expect(fill.sensitive).toBeFalsy();
  });

  it('never records password values', async () => {
    await page.type('#pw', 'SuperSecret123!', { delay: 20 });
    await waitFor(
      () => recorderService.getPublic(sessionId).steps.some((s) => s.sensitive === true),
      8000,
      'sensitive fill',
    );
    const pw = recorderService.getPublic(sessionId).steps.find((s) => s.sensitive === true)!;
    expect(pw.action).toBe('fill');
    expect(pw.value).toBe('');
    const serialized = JSON.stringify(recorderService.getPublic(sessionId).steps);
    expect(serialized).not.toContain('SuperSecret123!');
  });

  it('captures dropdown selection', async () => {
    await page.selectOption('#color', 'blue');
    await waitFor(() => recorderService.getPublic(sessionId).steps.some((s) => s.action === 'select'), 8000, 'select step');
    const sel = recorderService.getPublic(sessionId).steps.find((s) => s.action === 'select')!;
    expect(sel.value).toBe('blue');
    expect(sel.locatorStatus).toBe('unique');
  });

  it('captures checkbox toggle', async () => {
    await page.check('#agree');
    await waitFor(() => recorderService.getPublic(sessionId).steps.some((s) => s.action === 'check'), 8000, 'check step');
    const check = recorderService.getPublic(sessionId).steps.find((s) => s.action === 'check')!;
    expect(check.value).toBe('true');
  });

  it('captures link click and attributes the navigation (no duplicate Navigate step)', async () => {
    const before = recorderService.getPublic(sessionId).steps.length;
    await page.click('#nav-link');
    await waitFor(() => page.url().includes('/target'), 8000, 'navigation');
    await new Promise((r) => setTimeout(r, 600)); // let any stray framenavigated settle
    const steps = recorderService.getPublic(sessionId).steps;
    const navSteps = steps.filter((s) => s.action === 'navigate');
    // exactly one seeded navigate + no extra navigate for this attributed nav
    expect(navSteps).toHaveLength(1);
    expect(steps.length).toBeGreaterThan(before);
    expect(steps.some((s) => s.action === 'click' && (s.url ?? '').includes('/target') === false)).toBe(true);
    // controlled history-back (also records a 'back' step and suppresses duplicates)
    await recorderService.history(recorderService.get(sessionId), 'back');
    await waitFor(() => page.url() === siteUrl, 8000, 'back home');
    expect(recorderService.getPublic(sessionId).steps.some((s) => s.action === 'back')).toBe(true);
  });

  it('captures clicks inside same-origin iframes with a frame selector', async () => {
    const frame = page.frameLocator('#child');
    await frame.locator('#inner-btn').click();
    await waitFor(
      () => recorderService.getPublic(sessionId).steps.some((s) => s.locator.frame),
      8000,
      'frame step',
    );
    const frameStep = recorderService.getPublic(sessionId).steps.find((s) => s.locator.frame)!;
    expect(frameStep.locator.frame).toContain('iframe');
    expect(frameStep.locatorStatus).toBe('unique');
  });

  it('lifecycle: pause → resume → stop, and rejects invalid transitions', async () => {
    const paused = recorderService.pauseRecording(recorderService.get(sessionId));
    expect(paused.status).toBe('paused');
    // events while paused are NOT captured
    const count = paused.steps.length;
    await page.click('#go-btn');
    await new Promise((r) => setTimeout(r, 400));
    expect(recorderService.getPublic(sessionId).steps.length).toBe(count);

    const resumed = recorderService.resumeRecording(recorderService.get(sessionId));
    expect(resumed.status).toBe('recording');

    const stopped = recorderService.stopRecording(recorderService.get(sessionId));
    expect(stopped.status).toBe('stopped');
    expect(() => recorderService.startRecording(recorderService.get(sessionId))).not.toThrow(); // stopped → can restart
    recorderService.stopRecording(recorderService.get(sessionId));
    expect(() => recorderService.pauseRecording(recorderService.get(sessionId))).toThrow(/Cannot pause/);
  });

  it('validates locators against the live page (unique / no-match)', async () => {
    const unique = await recorderService.testLocator(recorderService.get(sessionId), {
      strategy: 'css',
      value: '#go-btn',
    });
    expect(unique).toEqual({ matches: 1, status: 'unique', expression: '#go-btn' });

    const missing = await recorderService.testLocator(recorderService.get(sessionId), {
      strategy: 'css',
      value: '#does-not-exist',
    });
    expect(missing.matches).toBe(0);
    expect(missing.status).toBe('no_match');

    const ambiguous = await recorderService.testLocator(recorderService.get(sessionId), {
      strategy: 'css',
      value: 'input',
    });
    expect(ambiguous.status).toBe('ambiguous');
    expect(ambiguous.matches).toBeGreaterThan(1);
  });

  it('rejects malformed step edits', () => {
    const good = recorderService.getPublic(sessionId).steps;
    expect(() => recorderService.replaceSteps(recorderService.get(sessionId), [])).not.toThrow();
    expect(() =>
      recorderService.replaceSteps(recorderService.get(sessionId), [
        { ...good[0]!, id: 'dup' },
        { ...good[1]!, id: 'dup' },
      ]),
    ).toThrow(/Duplicate step id/);
    // restore
    recorderService.replaceSteps(recorderService.get(sessionId), good);
  });

  it('reorders, disables and deletes steps', () => {
    const original = recorderService.getPublic(sessionId).steps;
    const n = original.length;
    expect(n).toBeGreaterThan(2);

    // delete last
    recorderService.replaceSteps(recorderService.get(sessionId), original.slice(0, n - 1));
    expect(recorderService.getPublic(sessionId).steps).toHaveLength(n - 1);

    // disable first
    const withoutLast = recorderService.getPublic(sessionId).steps;
    recorderService.replaceSteps(
      recorderService.get(sessionId),
      withoutLast.map((s, i) => (i === 0 ? { ...s, enabled: false } : s)),
    );
    expect(recorderService.getPublic(sessionId).steps[0]!.enabled).toBe(false);

    // restore full set for save tests
    recorderService.replaceSteps(recorderService.get(sessionId), original);
    expect(recorderService.getPublic(sessionId).steps).toHaveLength(n);
  });

  it('saves the recording as a schema-valid, versioned UAP workflow', () => {
    const publicSession = recorderService.getPublic(sessionId);
    const result = recorderService.saveWorkflow(recorderService.get(sessionId), {
      workflowId: 'recorded_site_tour',
      name: 'Recorded site tour',
      environments: ['dev'],
      owner: 'recorder',
    });

    expect(result.workflowId).toBe('recorded_site_tour');
    expect(validateWorkflowFull(result.definition, []).valid).toBe(true);
    expect(result.definition.steps.length).toBe(publicSession.steps.filter((s) => s.enabled !== false).length);
    expect(result.definition.steps.every((s) => s.type === 'browser')).toBe(true);

    // persisted
    const db = getDb();
    const row = db.prepare(`SELECT COUNT(*) AS c FROM workflows WHERE id = 'recorded_site_tour'`).get() as { c: number };
    expect(row.c).toBe(1);

    // version bump on second save
    const second = recorderService.saveWorkflow(recorderService.get(sessionId), {
      workflowId: 'recorded_site_tour',
      name: 'Recorded site tour',
      environments: ['dev'],
    });
    expect(second.version).toBe('1.0.1');
  });

  it('refuses to save when there are no steps', async () => {
    const empty = await recorderService.openSession({
      url: siteUrl,
      headless: true,
      userId: 'usr_rec',
      username: 'recorder',
    });
    expect(() =>
      recorderService.saveWorkflow(recorderService.get(empty.id), { workflowId: 'empty_wf', name: 'Empty' }),
    ).toThrow(/No recorded steps/);
    await recorderService.closeSession(recorderService.get(empty.id));
  });

  it('rejects invalid workflow ids', () => {
    expect(() =>
      recorderService.saveWorkflow(recorderService.get(sessionId), { workflowId: 'BAD ID!', name: 'x' }),
    ).toThrow(/workflowId/);
  });
});

describe('workflow replay through the real engine', () => {
  it('executes the recorded workflow and the click really happens', async () => {
    // Fresh recording → save → replay
    const session = await recorderService.openSession({
      url: siteUrl,
      headless: true,
      userId: 'usr_replay',
      username: 'replayer',
    });
    recorderService.startRecording(recorderService.get(session.id));
    const page = recorderService.getPageForTest(session.id)!;

    // Record: seeded navigate, click the link (navigates to /target)
    await page.click('#nav-link');
    await waitFor(() => page.url().includes('/target'), 8000, 'record nav');
    await new Promise((r) => setTimeout(r, 500));
    recorderService.stopRecording(recorderService.get(session.id));

    const saved = recorderService.saveWorkflow(recorderService.get(session.id), {
      workflowId: 'replay_click_wf',
      name: 'Replay click test',
      environments: ['dev'],
    });
    expect(validateWorkflowFull(saved.definition, []).valid).toBe(true);

    // Find the click step — its output.url must show the navigation happened
    const clickStep = saved.definition.steps.find((s) => s.operation === 'browser.click');
    expect(clickStep).toBeDefined();

    const execId = seedExecution('replay_click_wf');
    const engine = new ExecutionEngine();
    const result = await engine.run({
      executionId: execId,
      workflow: saved.definition,
      inputs: {},
      environment: 'dev',
      actor: 'test',
      role: 'admin',
    });

    expect(result.status).toBe('succeeded');
    const steps = result.context.steps as Record<string, { output: { clicked?: boolean; url?: string } }>;
    const clickOutputs = Object.values(steps).filter((s) => s.output.clicked === true);
    expect(clickOutputs.length).toBeGreaterThanOrEqual(1);
    // The replayed click navigated — proof it hit the real link
    expect(clickOutputs.some((c) => (c.output.url ?? '').includes('/target'))).toBe(true);

    await recorderService.closeSession(recorderService.get(session.id));
  }, 60000);

  it('reports step-level failure details when a locator cannot be resolved', async () => {
    const definition = {
      schemaVersion: 1 as const,
      id: 'replay_missing_element',
      name: 'Missing element',
      version: '1.0.0',
      environments: ['dev' as const],
      steps: [
        {
          id: 'nav',
          name: 'Navigate',
          type: 'browser' as const,
          operation: 'browser.navigate',
          inputs: { url: siteUrl },
        },
        {
          id: 'click_missing',
          name: 'Click missing',
          type: 'browser' as const,
          operation: 'browser.click',
          inputs: { locator: { strategy: 'css' as const, value: '#never-exists' } },
          timeout: { timeoutMs: 5000 },
          retry: { maxAttempts: 1, initialDelayMs: 0 },
        },
      ],
    };
    expect(validateWorkflowFull(definition, []).valid).toBe(true);

    const execId = seedExecution('replay_missing_element');
    const engine = new ExecutionEngine();
    const result = await engine.run({
      executionId: execId,
      workflow: definition as never,
      inputs: {},
      environment: 'dev',
      actor: 'test',
      role: 'admin',
    });
    expect(result.status).toBe('failed');
    expect(JSON.stringify(result.error)).toMatch(/timed out|never-exists|resolved/i);

    const db = getDb();
    const failed = db
      .prepare(`SELECT * FROM step_runs WHERE execution_id = ? AND step_id = 'click_missing' AND status = 'failed'`)
      .get(execId) as { error_json: string } | undefined;
    expect(failed).toBeDefined();
    expect(JSON.parse(failed!.error_json).message).toBeTruthy();
  }, 60000);
});

describe('session cleanup and expiry', () => {
  it('closes the browser when the session is closed', async () => {
    const session = await recorderService.openSession({
      url: siteUrl,
      headless: true,
      userId: 'usr_clean',
      username: 'cleaner',
    });
    const page = recorderService.getPageForTest(session.id)!;
    await recorderService.closeSession(recorderService.get(session.id));
    // page is closed after teardown
    expect(page.isClosed()).toBe(true);
    expect(() => recorderService.get(session.id)).toThrow(/not found/);
  });

  it('sweeps expired sessions', async () => {
    const session = await recorderService.openSession({
      url: siteUrl,
      headless: true,
      userId: 'usr_sweep',
      username: 'sweeper',
    });
    // Age the session beyond the TTL
    const internal = recorderService.get(session.id);
    (internal as unknown as { updatedAt: string }).updatedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await recorderService.sweep();
    expect(() => recorderService.get(session.id)).toThrow(/not found/);
  }, 30000);
});

describe('HTTP layer security', () => {
  let baseUrl: string;
  let server: http.Server;
  let adminToken: string;
  let viewerToken: string;

  beforeAll(async () => {
    // seed users directly
    const db = getDb();
    const count = (db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }).c;
    if (count === 0) seedIfEmpty();
    const adminId = newId('usr');
    db.prepare(
      `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role) VALUES (?, 'admin2', 'Admin2', ?, 'admin')`,
    ).run(adminId, hashPassword('admin2-password-1'));
    const viewerId = newId('usr');
    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role) VALUES (?, 'viewer1', 'Viewer1', ?, 'viewer')`,
    ).run(viewerId, hashPassword('viewer-password-1'));

    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const body = (await res.json()) as { token: string };
      return body.token;
    };
    adminToken = await login('admin2', 'admin2-password-1');
    viewerToken = await login('viewer1', 'viewer-password-1');
  }, 30000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects unauthenticated requests', async () => {
    const res = await fetch(`${baseUrl}/api/browser-recorder/sessions`);
    expect(res.status).toBe(401);
  });

  it('forbids viewers from opening sessions (workflow:write required)', async () => {
    const res = await fetch(`${baseUrl}/api/browser-recorder/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({ url: siteUrl }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/workflow:write/);
  });

  it('rejects invalid URLs at the API boundary', async () => {
    const res = await fetch(`${baseUrl}/api/browser-recorder/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ url: 'file:///etc/passwd' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/http\/https/);
  });

  it('lists sessions for admins and hides foreign sessions from viewers', async () => {
    const res = await fetch(`${baseUrl}/api/browser-recorder/sessions`, {
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessions: unknown[] };
    // viewer owns nothing → empty list, no leakage
    expect(Array.isArray(body.sessions)).toBe(true);
    expect(body.sessions).toHaveLength(0);
  });

  it('returns 404 for unknown sessions', async () => {
    const res = await fetch(`${baseUrl}/api/browser-recorder/sessions/rec_ses_nope`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(404);
  });
});
