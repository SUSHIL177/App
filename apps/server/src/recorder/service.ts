/**
 * Browser Recorder service — owns Playwright session lifecycle, recording
 * state, event capture, locator validation, step editing and workflow
 * serialization. Route handlers stay thin; all browser logic lives here.
 *
 * Security:
 *  - Navigation URLs pass url-policy (SSRF / allowlist) before every goto.
 *  - Password values are never stored (sensitive flag, empty value).
 *  - No CDP/debug port is exposed; Playwright launches via pipe.
 *  - Sessions expire (TTL) and are cleaned up by a sweeper.
 *  - Every lifecycle transition is audited by the routes layer.
 */

import { getDb, newId } from '../db/database.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import {
  loadPlaywright,
  type PwBrowser,
  type PwContext,
  type PwLocator,
  type PwModule,
  type PwPage,
} from '../adapters/playwright-loader.js';
import { INJECTED_SOURCE } from './injected.js';
import { assertNavigationAllowed, UrlPolicyError } from './url-policy.js';
import {
  buildCandidates,
  pickLocator,
  specFromCandidate,
  specToExpression,
  type GeneratedLocator,
} from './locator.js';
import { serializeRecording } from './serializer.js';
import type {
  LocatorCandidate,
  LocatorSpec,
  PageCaptureEvent,
  RecorderEvent,
  RecorderSessionPublic,
  RecorderStatus,
  RecordedStep,
} from './types.js';
import type { WorkflowDefinition } from '@uap/workflow-schema';
import { validateWorkflowFull } from '@uap/workflow-schema';

const SESSION_TTL_MS = Number(process.env.UAP_RECORDER_TTL_MINUTES ?? '30') * 60_000;
const MAX_STEPS = 500;
const MAX_EVENTS = 200;
const SCREENSHOT_MIN_INTERVAL_MS = 1200;

interface Session {
  id: string;
  status: RecorderStatus;
  url: string;
  pageTitle: string;
  startedAt: string;
  updatedAt: string;
  recordingStartedAt: string | null;
  createdBy: string;
  createdByUsername: string;
  headless: boolean;
  captureScroll: boolean;
  steps: RecordedStep[];
  events: RecorderEvent[];
  error: string | null;
  savedWorkflowId: string | null;
  stepCounter: number;
  browser: PwBrowser | null;
  context: PwContext | null;
  page: PwPage | null;
  /** last recorded action timestamp — used to attribute navigations */
  lastActionAt: number;
  lastTargetKey: string | null;
  lastScreenshotAt: number;
  closedAt: number | null;
}

export class RecorderError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'RecorderError';
  }
}

function policyOpts(): { allowPrivate: boolean; allowlist: string[] } {
  return {
    allowPrivate: process.env.UAP_RECORDER_ALLOW_PRIVATE === 'true',
    allowlist: config.egressAllowlist,
  };
}

function toPublic(s: Session): RecorderSessionPublic {
  return {
    id: s.id,
    status: s.status,
    url: s.page ? safeUrl(s.page) : s.url,
    pageTitle: s.pageTitle,
    startedAt: s.startedAt,
    updatedAt: s.updatedAt,
    recordingStartedAt: s.recordingStartedAt,
    createdBy: s.createdBy,
    createdByUsername: s.createdByUsername,
    headless: s.headless,
    captureScroll: s.captureScroll,
    steps: s.steps,
    events: s.events,
    error: s.error,
    savedWorkflowId: s.savedWorkflowId,
    stepCounter: s.stepCounter,
  };
}

function safeUrl(page: PwPage): string {
  try {
    return page.url();
  } catch {
    return '';
  }
}

class RecorderService {
  private sessions = new Map<string, Session>();
  private sweeper: NodeJS.Timeout | null = null;

  // -------------------------------------------------------------------------
  // Session lifecycle
  // -------------------------------------------------------------------------

  async openSession(opts: {
    url: string;
    headless?: boolean;
    captureScroll?: boolean;
    userId: string;
    username: string;
  }): Promise<RecorderSessionPublic> {
    // Validate URL BEFORE launching anything
    let navigable: URL;
    try {
      navigable = await assertNavigationAllowed(opts.url, policyOpts());
    } catch (err) {
      if (err instanceof UrlPolicyError) throw new RecorderError(err.message, 400);
      throw err;
    }

    const pw = await loadPlaywright();
    if (!pw) {
      throw new RecorderError(
        'Playwright is not installed. Run: npm install playwright --workspace @uap/server && npx playwright install chromium',
        501,
      );
    }

    const id = newId('rec_ses');
    const session: Session = {
      id,
      status: 'browser_opening',
      url: navigable.toString(),
      pageTitle: '',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      recordingStartedAt: null,
      createdBy: opts.userId,
      createdByUsername: opts.username,
      headless: opts.headless === true,
      captureScroll: opts.captureScroll === true,
      steps: [],
      events: [],
      error: null,
      savedWorkflowId: null,
      stepCounter: 0,
      browser: null,
      context: null,
      page: null,
      lastActionAt: 0,
      lastTargetKey: null,
      lastScreenshotAt: 0,
      closedAt: null,
    };
    this.sessions.set(id, session);
    this.pushEvent(session, 'info', `Opening browser → ${navigable.toString()}`);
    this.startSweeper();

    try {
      const browser = await pw.chromium.launch({ headless: session.headless });
      const context = await browser.newContext({
        viewport: { width: 1366, height: 900 },
        // No persisted state: fresh context, cookies discarded on close.
      });

      // Bind the capture channel BEFORE any page loads.
      await context.exposeBinding('__uapRecCapture', (_source, rawEvent: unknown) => {
        this.onCaptureEvent(session, rawEvent as PageCaptureEvent);
      });
      await context.addInitScript({ content: INJECTED_SOURCE });

      // SSRF guard on every main-frame navigation the page attempts.
      await context.route('**/*', async (route: unknown) => {
        const req = (route as { request(): { url(): string; resourceType(): string } }).request();
        if (req.resourceType() === 'document') {
          try {
            await assertNavigationAllowed(req.url(), policyOpts());
          } catch {
            await (route as { abort(): Promise<void> }).abort();
            this.pushEvent(session, 'warn', `Blocked navigation to ${redact(req.url())}`);
            return;
          }
        }
        await (route as { continue(): Promise<void> }).continue();
      });

      const page = await context.newPage();

      // Track page-level navigations to record explicit Navigate steps when
      // the user moves without a recorded click (address-bar style nav is
      // done through our controlled navigate endpoint, which suppresses the
      // duplicate via lastActionAt).
      page.on('framenavigated', (frame: unknown) => {
        const f = frame as { url(): string; parentFrame(): unknown };
        if (f.parentFrame()) return; // sub-frames only
        const url = safeUrl(page);
        session.url = url;
        session.updatedAt = new Date().toISOString();
        void this.refreshTitle(session);
        if (session.status !== 'recording') return;
        // Attribute to a just-recorded click/submit, otherwise add a step.
        if (Date.now() - session.lastActionAt < 2500) return;
        if (session.steps.some((s) => s.action === 'navigate' && s.url === url)) return;
        this.appendStep(session, {
          action: 'navigate',
          element: 'Page navigation',
          url,
          locator: { strategy: 'css', value: 'body' },
          idempotency: 'idempotent',
        });
        this.pushEvent(session, 'info', `Navigated → ${redact(url)}`);
      });

      page.on('close', () => {
        if (session.status !== 'stopped' && session.status !== 'error') {
          session.status = 'error';
          session.error = 'Browser window was closed';
          this.pushEvent(session, 'warn', 'Browser window closed by user');
        }
      });

      session.browser = browser;
      session.context = context;
      session.page = page;

      await page.goto(navigable.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
      session.status = 'ready';
      session.url = safeUrl(page);
      await this.refreshTitle(session);
      this.pushEvent(session, 'info', `Browser ready — ${session.pageTitle || redact(session.url)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.status = 'error';
      session.error = msg;
      this.pushEvent(session, 'error', `Failed to open browser: ${msg}`);
      logger.warn('recorder browser launch failed', { sessionId: id, error: msg });
      await this.teardown(session).catch(() => undefined);
      throw new RecorderError(`Failed to open browser: ${msg}`, 502);
    }

    session.updatedAt = new Date().toISOString();
    return toPublic(session);
  }

  private async refreshTitle(session: Session): Promise<void> {
    if (!session.page) return;
    try {
      session.pageTitle = await session.page.title();
    } catch {
      session.pageTitle = '';
    }
  }

  // -------------------------------------------------------------------------
  // Recording lifecycle
  // -------------------------------------------------------------------------

  startRecording(session: Session): RecorderSessionPublic {
    this.requireBrowser(session);
    if (session.status !== 'ready' && session.status !== 'paused' && session.status !== 'stopped') {
      throw new RecorderError(`Cannot start recording from status "${session.status}"`, 409);
    }
    session.status = 'recording';
    if (!session.recordingStartedAt) session.recordingStartedAt = new Date().toISOString();
    session.error = null;
    // Seed step 1 with the page the user is on when recording begins.
    if (session.steps.length === 0 && session.page) {
      const currentUrl = safeUrl(session.page);
      if (currentUrl && currentUrl !== 'about:blank') {
        this.appendStep(session, {
          action: 'navigate',
          element: session.pageTitle || 'Homepage',
          url: currentUrl,
          locator: { strategy: 'css', value: 'body' },
          idempotency: 'idempotent',
        });
      }
    }
    session.updatedAt = new Date().toISOString();
    this.pushEvent(session, 'info', session.steps.length > 0 ? 'Recording resumed' : 'Recording started');
    void session.page?.evaluate('window.__uapRecCaptureScroll = ' + String(session.captureScroll)).catch(() => undefined);
    return toPublic(session);
  }

  pauseRecording(session: Session): RecorderSessionPublic {
    if (session.status !== 'recording') {
      throw new RecorderError(`Cannot pause from status "${session.status}"`, 409);
    }
    session.status = 'paused';
    session.updatedAt = new Date().toISOString();
    this.pushEvent(session, 'info', 'Recording paused');
    return toPublic(session);
  }

  resumeRecording(session: Session): RecorderSessionPublic {
    if (session.status !== 'paused') {
      throw new RecorderError(`Cannot resume from status "${session.status}"`, 409);
    }
    return this.startRecording(session);
  }

  stopRecording(session: Session): RecorderSessionPublic {
    if (session.status !== 'recording' && session.status !== 'paused') {
      throw new RecorderError(`Cannot stop from status "${session.status}"`, 409);
    }
    session.status = 'stopped';
    session.updatedAt = new Date().toISOString();
    this.pushEvent(session, 'info', `Recording stopped — ${session.steps.length} step(s) captured`);
    return toPublic(session);
  }

  clearSteps(session: Session): RecorderSessionPublic {
    session.steps = [];
    session.stepCounter = 0;
    session.savedWorkflowId = null;
    session.updatedAt = new Date().toISOString();
    this.pushEvent(session, 'info', 'Recording cleared');
    return toPublic(session);
  }

  async closeSession(session: Session): Promise<void> {
    await this.teardown(session);
    this.sessions.delete(session.id);
  }

  private requireBrowser(session: Session): void {
    if (!session.page || !session.browser) {
      throw new RecorderError('Browser session is not open', 409);
    }
  }

  // -------------------------------------------------------------------------
  // Controlled navigation (used by the recorder UI)
  // -------------------------------------------------------------------------

  async navigate(session: Session, url: string): Promise<RecorderSessionPublic> {
    this.requireBrowser(session);
    let target: URL;
    try {
      target = await assertNavigationAllowed(url, policyOpts());
    } catch (err) {
      if (err instanceof UrlPolicyError) throw new RecorderError(err.message, 400);
      throw err;
    }
    session.lastActionAt = Date.now(); // suppress framenavigated duplicate
    try {
      await session.page!.goto(target.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RecorderError(`Navigation failed: ${msg}`, 502);
    }
    session.url = safeUrl(session.page!);
    await this.refreshTitle(session);
    session.updatedAt = new Date().toISOString();

    if (session.status === 'recording') {
      this.appendStep(session, {
        action: 'navigate',
        element: session.pageTitle || 'Page',
        url: session.url,
        locator: { strategy: 'css', value: 'body' },
        idempotency: 'idempotent',
      });
      this.pushEvent(session, 'info', `Navigated → ${redact(session.url)}`);
    }
    return toPublic(session);
  }

  async history(session: Session, direction: 'back' | 'forward'): Promise<RecorderSessionPublic> {
    this.requireBrowser(session);
    session.lastActionAt = Date.now();
    try {
      if (direction === 'back') await session.page!.goBack({ timeout: 15000 });
      else await session.page!.goForward({ timeout: 15000 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RecorderError(`History ${direction} failed: ${msg}`, 502);
    }
    session.url = safeUrl(session.page!);
    await this.refreshTitle(session);
    session.updatedAt = new Date().toISOString();
    if (session.status === 'recording') {
      this.appendStep(session, {
        action: direction,
        element: 'History',
        url: session.url,
        locator: { strategy: 'css', value: 'body' },
        idempotency: 'idempotent',
      });
    }
    return toPublic(session);
  }

  async screenshot(session: Session): Promise<Buffer> {
    this.requireBrowser(session);
    const now = Date.now();
    if (now - session.lastScreenshotAt < SCREENSHOT_MIN_INTERVAL_MS) {
      throw new RecorderError('Screenshot rate limit', 429);
    }
    session.lastScreenshotAt = now;
    try {
      return await session.page!.screenshot({ type: 'png' });
    } catch (err) {
      throw new RecorderError(`Screenshot failed: ${err instanceof Error ? err.message : String(err)}`, 502);
    }
  }

  // -------------------------------------------------------------------------
  // Capture pipeline
  // -------------------------------------------------------------------------

  private onCaptureEvent(session: Session, ev: PageCaptureEvent): void {
    if (session.status !== 'recording' || !ev || typeof ev !== 'object') return;
    if (session.steps.length >= MAX_STEPS) {
      this.pushEvent(session, 'warn', `Step limit (${MAX_STEPS}) reached — recording further actions`);
      return;
    }

    // Duplicate prevention: same targetKey within a short window → merge.
    const now = Date.now();
    if (session.lastTargetKey && ev.targetKey === session.lastTargetKey && now - session.lastActionAt < 600) {
      const last = session.steps[session.steps.length - 1];
      if (last && last.action === ev.kind) {
        if (ev.kind === 'fill' && !ev.sensitive) last.value = ev.value ?? last.value;
        session.lastActionAt = now;
        session.updatedAt = new Date().toISOString();
        return;
      }
    }
    session.lastActionAt = now;
    session.lastTargetKey = ev.targetKey ?? null;

    // Fill coalescing: consecutive fills to the same target → update last step.
    if (ev.kind === 'fill') {
      const last = session.steps[session.steps.length - 1];
      if (last && last.action === 'fill' && (last.targetKey === ev.targetKey || sameFillTarget(last, ev))) {
        if (!ev.sensitive) last.value = ev.value ?? '';
        last.capturedAt = new Date().toISOString();
        session.updatedAt = last.capturedAt;
        return;
      }
    }

    void this.appendCapturedStep(session, ev);
  }

  private async appendCapturedStep(session: Session, ev: PageCaptureEvent): Promise<void> {
    const action = mapKindToAction(ev);
    const locator = await this.generateLocator(session, ev);

    const step = this.appendStep(session, {
      action,
      element: ev.label || ev.tag,
      locator: ev.frame ? { ...locator.locator, frame: ev.frame } : locator.locator,
      value: ev.sensitive ? '' : ev.value,
      sensitive: ev.sensitive === true,
      key: ev.key,
      targetKey: ev.targetKey,
      idempotency: defaultIdempotency(action),
      locatorStatus: locator.status,
      locatorConfidence: locator.confidence,
      locatorCandidates: locator.candidates,
      warnings: locator.warnings.length ? locator.warnings : undefined,
    });

    if (locator.status === 'ambiguous') {
      this.pushEvent(session, 'warn', `Ambiguous locator for "${step.element}" — edit before saving`);
    }
    session.updatedAt = new Date().toISOString();
  }

  /**
   * Build candidates from the live snapshot, then validate each against the
   * current page (match count). Never claims uniqueness without counting.
   */
  private async generateLocator(session: Session, ev: PageCaptureEvent): Promise<GeneratedLocator> {
    const page = session.page;
    if (!page) {
      return pickLocator(buildCandidates(ev).map((c) => ({ ...c, matches: -1 })));
    }
    const candidates = buildCandidates(ev);
    const root = ev.frame ? page.frameLocator(ev.frame) : page;

    for (const c of candidates) {
      try {
        c.matches = await countMatches(root, c);
      } catch {
        c.matches = 0;
      }
      if (c.matches === 1) break; // first unique wins — stop early
    }
    return pickLocator(candidates);
  }

  // -------------------------------------------------------------------------
  // Step editing
  // -------------------------------------------------------------------------

  replaceSteps(session: Session, steps: RecordedStep[]): RecorderSessionPublic {
    if (!Array.isArray(steps)) throw new RecorderError('steps must be an array', 400);
    if (steps.length > MAX_STEPS) throw new RecorderError(`Too many steps (max ${MAX_STEPS})`, 400);

    const seen = new Set<string>();
    for (const s of steps) {
      if (!s || typeof s.id !== 'string' || !s.id) throw new RecorderError('Each step needs an id', 400);
      if (!s.action) throw new RecorderError(`Step ${s.id}: missing action`, 400);
      if (seen.has(s.id)) throw new RecorderError(`Duplicate step id ${s.id}`, 400);
      seen.add(s.id);
      if (s.sensitive) s.value = ''; // never persist sensitive values
    }
    session.steps = steps;
    session.updatedAt = new Date().toISOString();
    this.pushEvent(session, 'info', `Steps updated (${steps.length})`);
    return toPublic(session);
  }

  /** Re-validate an edited locator against the live page. */
  async testLocator(session: Session, spec: LocatorSpec): Promise<{ matches: number; status: string; expression: string }> {
    this.requireBrowser(session);
    const expression = specToExpression(spec);
    const root = spec.frame ? session.page!.frameLocator(spec.frame) : session.page!;
    let matches: number;
    try {
      matches = await countSpecMatches(root, spec);
    } catch (err) {
      throw new RecorderError(`Locator test failed: ${err instanceof Error ? err.message : String(err)}`, 400);
    }
    return {
      matches,
      status: matches === 1 ? 'unique' : matches === 0 ? 'no_match' : 'ambiguous',
      expression,
    };
  }

  // -------------------------------------------------------------------------
  // Save as workflow
  // -------------------------------------------------------------------------

  saveWorkflow(
    session: Session,
    opts: { workflowId: string; name: string; description?: string; environments?: string[]; owner?: string },
  ): { workflowId: string; version: string; definition: WorkflowDefinition } {
    if (session.steps.filter((s) => s.enabled !== false).length === 0) {
      throw new RecorderError('No recorded steps to save', 400);
    }
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(opts.workflowId)) {
      throw new RecorderError('workflowId must match ^[a-z0-9][a-z0-9_-]{1,63}$', 400);
    }

    const definition = serializeRecording(session.steps, {
      workflowId: opts.workflowId,
      name: opts.name,
      description: opts.description,
      environments: opts.environments,
      owner: opts.owner ?? session.createdByUsername,
    });

    const validation = validateWorkflowFull(definition, knownWorkflowIds());
    if (!validation.valid) {
      throw new RecorderError(
        `Generated workflow failed validation: ${validation.issues.map((i) => i.message).join('; ')}`,
        422,
      );
    }

    const db = getDb();
    const existing = db
      .prepare(`SELECT version FROM workflows WHERE id = ? ORDER BY updated_at DESC LIMIT 1`)
      .get(opts.workflowId) as { version: string } | undefined;

    let version = definition.version;
    if (existing) {
      const [maj, min, pat] = existing.version.split('.').map(Number);
      version = `${maj}.${min}.${(pat ?? 0) + 1}`;
      definition.version = version;
    }

    db.prepare(
      `INSERT INTO workflows (id, name, version, definition_json, created_by) VALUES (?, ?, ?, ?, ?)`,
    ).run(opts.workflowId, opts.name, version, JSON.stringify(definition), session.createdBy);

    session.savedWorkflowId = opts.workflowId;
    session.updatedAt = new Date().toISOString();
    this.pushEvent(session, 'info', `Saved workflow "${opts.name}" v${version}`);
    return { workflowId: opts.workflowId, version, definition };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private appendStep(session: Session, partial: Partial<RecordedStep> & Pick<RecordedStep, 'action'>): RecordedStep {
    session.stepCounter += 1;
    const now = new Date().toISOString();
    const step: RecordedStep = {
      element: '',
      locator: { strategy: 'css', value: 'body' },
      locatorStatus: 'unverified',
      locatorConfidence: 'low',
      enabled: true,
      idempotency: 'idempotent',
      ...partial,
      id: `step_${session.stepCounter}`,
      capturedAt: now,
    };
    session.steps.push(step);
    session.updatedAt = now;
    return step;
  }

  private pushEvent(session: Session, level: RecorderEvent['level'], message: string): void {
    session.events.push({ at: new Date().toISOString(), level, message });
    if (session.events.length > MAX_EVENTS) {
      session.events.splice(0, session.events.length - MAX_EVENTS);
    }
  }

  private async teardown(session: Session): Promise<void> {
    // Mark stopped first so the page-close handler does not flag an error
    // when WE initiate the close.
    if (session.status !== 'error') session.status = 'stopped';
    try {
      await session.context?.close();
    } catch { /* already closed */ }
    try {
      await session.browser?.close();
    } catch { /* already closed */ }
    session.context = null;
    session.browser = null;
    session.page = null;
    session.closedAt = Date.now();
    if (session.status !== 'error') session.status = 'stopped';
  }

  // --- registry helpers -------------------------------------------------------

  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new RecorderError('Recorder session not found or expired', 404);
    return s;
  }

  getPublic(id: string): RecorderSessionPublic {
    return toPublic(this.get(id));
  }

  list(): RecorderSessionPublic[] {
    return [...this.sessions.values()].map(toPublic);
  }

  /**
   * @internal Test-only: access the live page of a session so integration
   * tests can drive real user interactions against the real browser.
   * Never exposed over HTTP.
   */
  getPageForTest(id: string): PwPage | null {
    return this.sessions.get(id)?.page ?? null;
  }

  /** Ownership: creator, or any admin (checked in routes with role). */
  assertOwner(session: Session, userId: string, isAdmin: boolean): void {
    if (!isAdmin && session.createdBy !== userId) {
      throw new RecorderError('You do not own this recorder session', 403);
    }
  }

  private startSweeper(): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => {
      void this.sweep();
    }, 60_000);
    this.sweeper.unref?.();
  }

  async sweep(): Promise<void> {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      const idleAt = Date.parse(session.updatedAt) || 0;
      if (now - idleAt > SESSION_TTL_MS) {
        this.pushEvent(session, 'warn', 'Session expired — browser closed');
        await this.teardown(session).catch(() => undefined);
        this.sessions.delete(session.id);
        logger.info('recorder session expired', { sessionId: session.id });
      }
    }
    if (this.sessions.size === 0 && this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  /** Close everything (server shutdown). */
  async shutdown(): Promise<void> {
    for (const session of this.sessions.values()) {
      await this.teardown(session).catch(() => undefined);
    }
    this.sessions.clear();
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
  }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function knownWorkflowIds(): string[] {
  const db = getDb();
  return (db.prepare(`SELECT DISTINCT id FROM workflows`).all() as { id: string }[]).map((r) => r.id);
}

function mapKindToAction(ev: PageCaptureEvent): RecordedStep['action'] {
  switch (ev.kind) {
    case 'click':
      // Enter/submit buttons arriving as clicks keep their input type
      return 'click';
    case 'fill':
      return 'fill';
    case 'select':
      return 'select';
    case 'check':
      return 'check';
    case 'press':
      return 'press';
    case 'submit':
      return 'submit';
    case 'upload':
      return 'upload';
    case 'scroll':
      return 'scroll';
    default:
      return 'click';
  }
}

function defaultIdempotency(action: RecordedStep['action']): RecordedStep['idempotency'] {
  // Clicks/submits can create server-side state → never blind-retry.
  if (action === 'click' || action === 'submit') return 'non-idempotent';
  return 'idempotent';
}

function sameFillTarget(step: RecordedStep, ev: PageCaptureEvent): boolean {
  const spec = step.locator;
  if (spec.strategy === 'css' && spec.value && ev.cssPath) return spec.value === ev.cssPath;
  if (spec.strategy === 'placeholder' && ev.attrs.placeholder) return spec.value === ev.attrs.placeholder;
  if (spec.strategy === 'testid' && ev.attrs['data-testid']) return spec.value === ev.attrs['data-testid'];
  return false;
}

async function countMatches(
  root: { locator(sel: string): PwLocator; getByRole(r: string, o?: unknown): PwLocator; getByLabel(n: string, o?: unknown): PwLocator; getByText(t: string, o?: unknown): PwLocator; getByTestId(id: string): PwLocator },
  c: LocatorCandidate,
): Promise<number> {
  const spec = specFromCandidate(c);
  return countSpecMatches(root, spec);
}

async function countSpecMatches(
  root: {
    locator(sel: string): PwLocator;
    getByRole(role: string, opts?: unknown): PwLocator;
    getByLabel(name: string, opts?: unknown): PwLocator;
    getByText(text: string, opts?: unknown): PwLocator;
    getByTestId(id: string): PwLocator;
  },
  spec: LocatorSpec,
): Promise<number> {
  let loc: PwLocator;
  switch (spec.strategy) {
    case 'role':
      loc = root.getByRole(spec.role ?? '', spec.name !== undefined ? { name: spec.name } : undefined);
      break;
    case 'label':
      loc = root.getByLabel(spec.name ?? '', { exact: spec.exact === true });
      break;
    case 'placeholder':
      loc = root.locator(`[placeholder="${escapeAttr(spec.value ?? spec.name ?? '')}"]`);
      break;
    case 'text':
      loc = root.getByText(spec.value ?? spec.name ?? '', { exact: spec.exact === true });
      break;
    case 'testid':
      loc = root.getByTestId(spec.value ?? '');
      break;
    case 'css':
      loc = root.locator(String(spec.value));
      break;
    case 'xpath':
      loc = root.locator(`xpath=${String(spec.value)}`);
      break;
    default:
      return 0;
  }
  return loc.count();
}

function escapeAttr(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function redact(url: string): string {
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return url;
  }
}

export const recorderService = new RecorderService();
