import path from 'node:path';
import fs from 'node:fs';

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required env var ${name}`);
  return v;
}

const dataDir = path.resolve(process.cwd(), env('UAP_DATA_DIR', './data'));
fs.mkdirSync(dataDir, { recursive: true });

export const config = {
  port: Number(env('PORT', '4000')),
  nodeEnv: env('NODE_ENV', 'development'),
  dataDir,
  dbPath: path.join(dataDir, 'uap.db'),
  vaultKey: env('UAP_VAULT_KEY', 'dev-only-insecure-key-change-me-0123456789abcdef'),
  sessionTtlSec: Number(env('UAP_SESSION_TTL', '28800')),
  /** Comma-separated host allowlist for outbound API calls. Empty = allow all. */
  egressAllowlist: (process.env.UAP_EGRESS_ALLOWLIST ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  reportsDir: path.join(dataDir, 'reports'),
  isProd: env('NODE_ENV', 'development') === 'production',
};

if (config.isProd && config.vaultKey.startsWith('dev-only')) {
  throw new Error('UAP_VAULT_KEY must be set to a strong value in production (openssl rand -hex 32)');
}

fs.mkdirSync(config.reportsDir, { recursive: true });

export type AppConfig = typeof config;
