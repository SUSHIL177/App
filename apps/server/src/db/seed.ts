import { getDb, newId } from './database.js';
import { hashPassword } from '../security/crypto.js';
import { logger } from '../logger.js';

/**
 * First-run seed: admin user + a demo application.
 * Password comes from env UAP_ADMIN_PASSWORD (dev default documented in README,
 * never committed as a production credential).
 */
export function seedIfEmpty(): void {
  const db = getDb();
  const userCount = (db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }).c;
  if (userCount > 0) return;

  const adminPassword = process.env.UAP_ADMIN_PASSWORD ?? 'admin-dev-change-me';
  const id = newId('usr');
  db.prepare(
    `INSERT INTO users (id, username, display_name, password_hash, role) VALUES (?, 'admin', 'Administrator', ?, 'admin')`,
  ).run(id, hashPassword(adminPassword));

  // Demo app for the sample workflow (mock base URL — replace with real endpoints)
  const appId = newId('app');
  db.prepare(
    `INSERT INTO applications (id, name, type, base_url, environment, connector_type, config_json, security_class, status)
     VALUES (?, 'Demo API (httpbin)', 'api', 'https://httpbin.org', 'dev', 'rest', '{"authType":"none"}', 'internal', 'configured')`,
  ).run(appId);

  logger.info('seeded initial admin user and demo application', {
    adminUsername: 'admin',
    passwordSource: process.env.UAP_ADMIN_PASSWORD ? 'env' : 'dev-default',
    demoAppId: appId,
  });
}
