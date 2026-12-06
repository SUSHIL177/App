import { createApp } from './app.js';
import { config } from './config.js';
import { getDb } from './db/database.js';
import { seedIfEmpty } from './db/seed.js';
import { recorderService } from './recorder/service.js';
import { logger } from './logger.js';

getDb();
seedIfEmpty();

const app = createApp();

const server = app.listen(config.port, '0.0.0.0', () => {
  logger.info('uap-server listening', { port: config.port, env: config.nodeEnv });
});

// Close recorder browsers cleanly on shutdown
const shutdown = (signal: string) => {
  logger.info('shutting down', { signal });
  server.close(() => {
    void recorderService.shutdown().finally(() => process.exit(0));
  });
  // Force-exit safety net
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
