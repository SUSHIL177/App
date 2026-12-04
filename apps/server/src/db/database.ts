import Database from 'better-sqlite3';
import { config } from '../config.js';
import { logger } from '../logger.js';

export type DB = Database.Database;

let db: DB | null = null;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','architect','engineer','approver','business_user','viewer')),
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS applications (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('browser','api','database','file','edi','connector','custom')),
  base_url      TEXT,
  environment   TEXT NOT NULL DEFAULT 'dev' CHECK (environment IN ('dev','qa','stage','uat','prod')),
  connector_type TEXT,
  config_json   TEXT NOT NULL DEFAULT '{}',
  security_class TEXT NOT NULL DEFAULT 'internal' CHECK (security_class IN ('public','internal','confidential','restricted')),
  status        TEXT NOT NULL DEFAULT 'unconfigured' CHECK (status IN ('unconfigured','configured','connected','error','disabled')),
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS credentials (
  id           TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('api_key','bearer','basic','oauth_client','db_password','cookie','custom')),
  ciphertext   BLOB NOT NULL,
  iv           BLOB NOT NULL,
  auth_tag     BLOB NOT NULL,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (application_id, name)
);

CREATE TABLE IF NOT EXISTS workflows (
  row_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL,
  name         TEXT NOT NULL,
  version      TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (id, version)
);

CREATE TABLE IF NOT EXISTS executions (
  id            TEXT PRIMARY KEY,
  workflow_id   TEXT NOT NULL,
  workflow_version TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending','running','waiting_approval','waiting_async','succeeded','failed','cancelled','stopped')),
  environment   TEXT NOT NULL DEFAULT 'dev',
  correlation_id TEXT,
  business_key  TEXT,
  inputs_json   TEXT NOT NULL DEFAULT '{}',
  state_json    TEXT NOT NULL DEFAULT '{}',
  context_json  TEXT NOT NULL DEFAULT '{}',
  error_json    TEXT,
  started_at    TEXT,
  finished_at   TEXT,
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS step_runs (
  id            TEXT PRIMARY KEY,
  execution_id  TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  step_id       TEXT NOT NULL,
  step_name     TEXT NOT NULL,
  step_type     TEXT NOT NULL,
  attempt       INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','skipped','waiting','cancelled')),
  input_json    TEXT,
  output_json   TEXT,
  error_json    TEXT,
  validation_json TEXT,
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  duration_ms   INTEGER
);

CREATE INDEX IF NOT EXISTS idx_step_runs_exec ON step_runs(execution_id);
CREATE INDEX IF NOT EXISTS idx_exec_status ON executions(status);
CREATE INDEX IF NOT EXISTS idx_exec_workflow ON executions(workflow_id);
CREATE INDEX IF NOT EXISTS idx_exec_created ON executions(created_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id     TEXT,
  actor       TEXT,
  action      TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  environment TEXT,
  detail_json TEXT,
  ip          TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);

CREATE TABLE IF NOT EXISTS rules (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  definition_json TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS approvals (
  id            TEXT PRIMARY KEY,
  execution_id  TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  step_id       TEXT NOT NULL,
  required_role TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  requested_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  decided_at    TEXT,
  decided_by    TEXT REFERENCES users(id),
  comment       TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`;

export function getDb(): DB {
  if (db) return db;
  db = new Database(config.dbPath);
  db.exec(SCHEMA);
  logger.info('database ready', { path: config.dbPath });
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

export function newId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}
