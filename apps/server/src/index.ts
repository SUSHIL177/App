import { createApp } from './app.js';
import { config } from './config.js';
import { getDb } from './db/database.js';
import { seedIfEmpty } from './db/seed.js';
import { logger } from './logger.js';

getDb();
seedIfEmpty();

const app = createApp();

app.listen(config.port, '0.0.0.0', () => {
  logger.info('uap-server listening', { port: config.port, env: config.nodeEnv });
});
