import { getDb, newId } from '../db/database.js';

export interface AuditEntry {
  userId?: string | null;
  actor?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  environment?: string | null;
  detail?: unknown;
  ip?: string | null;
}

/** Append-only audit trail. Never contains credential material. */
export function audit(entry: AuditEntry): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_log (id, user_id, actor, action, resource_type, resource_id, environment, detail_json, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId('aud'),
    entry.userId ?? null,
    entry.actor ?? null,
    entry.action,
    entry.resourceType,
    entry.resourceId ?? null,
    entry.environment ?? null,
    entry.detail ? JSON.stringify(entry.detail) : null,
    entry.ip ?? null,
  );
}

export function listAudit(limit = 200, offset = 0): unknown[] {
  const db = getDb();
  return db
    .prepare(`SELECT * FROM audit_log ORDER BY at DESC LIMIT ? OFFSET ?`)
    .all(limit, offset);
}
