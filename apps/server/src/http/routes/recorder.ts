import { Router } from 'express';
import { authenticate, requirePermission } from '../middleware.js';
import { audit } from '../../security/audit.js';
import { RecorderError, recorderService } from '../../recorder/service.js';
import type { LocatorSpec, RecordedStep } from '../../recorder/types.js';

/**
 * Browser Recorder API — thin HTTP layer over recorderService.
 * All browser logic lives in the service; handlers do authz, validation,
 * audit and error mapping only.
 */
export const recorderRouter = Router();
recorderRouter.use(authenticate);

function handleError(err: unknown, res: import('express').Response): void {
  if (err instanceof RecorderError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  res.status(500).json({ error: msg });
}

/** List active sessions (any workflow:read user may see their own; list is filtered by ownership in service). */
recorderRouter.get('/sessions', requirePermission('workflow:read'), (req, res) => {
  const user = req.user!;
  const all = recorderService.list();
  const visible = user.role === 'admin' || user.role === 'architect' ? all : all.filter((s) => s.createdBy === user.id);
  res.json({ sessions: visible });
});

/** Open a browser session at a URL (validates URL policy first). */
recorderRouter.post('/sessions', requirePermission('workflow:write'), async (req, res) => {
  const user = req.user!;
  const { url, headless, captureScroll } = req.body as { url?: string; headless?: boolean; captureScroll?: boolean };
  if (!url || typeof url !== 'string') {
    res.status(400).json({ error: 'url is required' });
    return;
  }
  try {
    const session = await recorderService.openSession({
      url,
      headless: headless === true,
      captureScroll: captureScroll === true,
      userId: user.id,
      username: user.username,
    });
    audit({
      userId: user.id,
      actor: user.username,
      action: 'recorder_session_opened',
      resourceType: 'recorder_session',
      resourceId: session.id,
      detail: { url },
      ip: req.ip,
    });
    res.status(201).json({ session });
  } catch (err) {
    handleError(err, res);
  }
});

function owned(permission: 'workflow:write' | 'workflow:read') {
  return requirePermission(permission);
}

/** Get session state (status, page, steps, events) — polled by the UI. */
recorderRouter.get('/sessions/:id', owned('workflow:read'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin' || req.user!.role === 'architect');
    res.json({ session: recorderService.getPublic(session.id) });
  } catch (err) {
    handleError(err, res);
  }
});

recorderRouter.post('/sessions/:id/start', owned('workflow:write'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    const pub = recorderService.startRecording(session);
    audit({ userId: req.user!.id, actor: req.user!.username, action: 'recorder_started', resourceType: 'recorder_session', resourceId: session.id, ip: req.ip });
    res.json({ session: pub });
  } catch (err) {
    handleError(err, res);
  }
});

recorderRouter.post('/sessions/:id/pause', owned('workflow:write'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    res.json({ session: recorderService.pauseRecording(session) });
  } catch (err) {
    handleError(err, res);
  }
});

recorderRouter.post('/sessions/:id/resume', owned('workflow:write'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    res.json({ session: recorderService.resumeRecording(session) });
  } catch (err) {
    handleError(err, res);
  }
});

recorderRouter.post('/sessions/:id/stop', owned('workflow:write'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    const pub = recorderService.stopRecording(session);
    audit({ userId: req.user!.id, actor: req.user!.username, action: 'recorder_stopped', resourceType: 'recorder_session', resourceId: session.id, detail: { steps: pub.steps.length }, ip: req.ip });
    res.json({ session: pub });
  } catch (err) {
    handleError(err, res);
  }
});

recorderRouter.post('/sessions/:id/clear', owned('workflow:write'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    res.json({ session: recorderService.clearSteps(session) });
  } catch (err) {
    handleError(err, res);
  }
});

/** Controlled navigation inside the recorded browser. */
recorderRouter.post('/sessions/:id/navigate', owned('workflow:write'), async (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    const { url } = req.body as { url?: string };
    if (!url) {
      res.status(400).json({ error: 'url required' });
      return;
    }
    res.json({ session: await recorderService.navigate(session, url) });
  } catch (err) {
    handleError(err, res);
  }
});

recorderRouter.post('/sessions/:id/history', owned('workflow:write'), async (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    const { direction } = req.body as { direction?: 'back' | 'forward' };
    if (direction !== 'back' && direction !== 'forward') {
      res.status(400).json({ error: 'direction must be back|forward' });
      return;
    }
    res.json({ session: await recorderService.history(session, direction) });
  } catch (err) {
    handleError(err, res);
  }
});

/** Live preview screenshot of the controlled browser (local only). */
recorderRouter.get('/sessions/:id/screenshot', owned('workflow:read'), async (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin' || req.user!.role === 'architect');
    const png = await recorderService.screenshot(session);
    res.type('png').send(png);
  } catch (err) {
    if (err instanceof RecorderError && err.status === 429) {
      res.status(429).end(); // UI silently skips
      return;
    }
    handleError(err, res);
  }
});

/** Replace the full step list (edit / reorder / delete / toggle in the UI). */
recorderRouter.put('/sessions/:id/steps', owned('workflow:write'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    const { steps } = req.body as { steps?: RecordedStep[] };
    if (!steps) {
      res.status(400).json({ error: 'steps array required' });
      return;
    }
    const pub = recorderService.replaceSteps(session, steps);
    audit({ userId: req.user!.id, actor: req.user!.username, action: 'recorder_steps_updated', resourceType: 'recorder_session', resourceId: session.id, detail: { count: steps.length }, ip: req.ip });
    res.json({ session: pub });
  } catch (err) {
    handleError(err, res);
  }
});

/** Validate an (edited) locator against the live page. */
recorderRouter.post('/sessions/:id/test-locator', owned('workflow:read'), async (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin' || req.user!.role === 'architect');
    const { locator } = req.body as { locator?: LocatorSpec };
    if (!locator || !locator.strategy) {
      res.status(400).json({ error: 'locator.strategy required' });
      return;
    }
    res.json(await recorderService.testLocator(session, locator));
  } catch (err) {
    handleError(err, res);
  }
});

/** Serialize recorded steps → native UAP workflow (validated, versioned). */
recorderRouter.post('/sessions/:id/save-workflow', owned('workflow:write'), (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    const { workflowId, name, description, environments } = req.body as {
      workflowId?: string;
      name?: string;
      description?: string;
      environments?: string[];
    };
    if (!workflowId || !name) {
      res.status(400).json({ error: 'workflowId and name required' });
      return;
    }
    const result = recorderService.saveWorkflow(session, {
      workflowId,
      name,
      description,
      environments,
      owner: req.user!.username,
    });
    audit({
      userId: req.user!.id,
      actor: req.user!.username,
      action: 'recorder_workflow_saved',
      resourceType: 'workflow',
      resourceId: result.workflowId,
      detail: { version: result.version, steps: result.definition.steps.length },
      ip: req.ip,
    });
    res.status(201).json(result);
  } catch (err) {
    handleError(err, res);
  }
});

/** Close browser and destroy the session. */
recorderRouter.delete('/sessions/:id', owned('workflow:write'), async (req, res) => {
  try {
    const session = recorderService.get(req.params.id!);
    recorderService.assertOwner(session, req.user!.id, req.user!.role === 'admin');
    await recorderService.closeSession(session);
    audit({ userId: req.user!.id, actor: req.user!.username, action: 'recorder_session_closed', resourceType: 'recorder_session', resourceId: req.params.id, ip: req.ip });
    res.json({ ok: true });
  } catch (err) {
    handleError(err, res);
  }
});
