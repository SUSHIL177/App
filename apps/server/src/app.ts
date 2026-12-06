import express from 'express';
import cors from 'cors';
import { authRouter } from './http/routes/auth.js';
import { applicationsRouter } from './http/routes/applications.js';
import { workflowsRouter } from './http/routes/workflows.js';
import { executionsRouter } from './http/routes/executions.js';
import { rulesRouter } from './http/routes/rules.js';
import { recorderRouter } from './http/routes/recorder.js';
import { reportsRouter, securityRouter, systemRouter } from './http/routes/system.js';
import { errorHandler } from './http/middleware.js';
import { logger } from './logger.js';

export function createApp(): express.Express {
  const app = express();

  app.use(cors({ origin: true, credentials: false }));
  app.use(express.json({ limit: '10mb' }));

  // Request logging (no bodies — may contain sensitive data)
  app.use((req, _res, next) => {
    logger.debug('request', { method: req.method, path: req.path });
    next();
  });

  app.use('/api', systemRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/applications', applicationsRouter);
  app.use('/api/workflows', workflowsRouter);
  app.use('/api/executions', executionsRouter);
  app.use('/api/rules', rulesRouter);
  app.use('/api/browser-recorder', recorderRouter);
  app.use('/api/security', securityRouter);
  app.use('/api/reports', reportsRouter);

  app.use((req, res) => {
    res.status(404).json({ error: `Not found: ${req.method} ${req.path}` });
  });
  app.use(errorHandler);

  return app;
}
