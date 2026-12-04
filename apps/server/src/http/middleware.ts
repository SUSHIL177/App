import type { NextFunction, Request, Response } from 'express';
import { getDb } from '../db/database.js';
import { hashToken } from '../security/crypto.js';
import { hasPermission, type Permission, type Role } from '../security/rbac.js';
import { audit } from '../security/audit.js';
import { logger } from '../logger.js';

export interface AuthUser {
  id: string;
  username: string;
  role: Role;
  displayName: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing bearer token' });
    return;
  }
  const token = header.slice(7);
  const tokenHash = hashToken(token);
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.role, u.display_name, u.disabled, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as
    | { id: string; username: string; role: Role; display_name: string; disabled: number; expires_at: string }
    | undefined;

  if (!row || row.disabled === 1 || Date.parse(row.expires_at) < Date.now()) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  req.user = { id: row.id, username: row.username, role: row.role, displayName: row.display_name };
  next();
}

export function requirePermission(permission: Permission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    if (!hasPermission(req.user.role, permission)) {
      audit({
        userId: req.user.id,
        actor: req.user.username,
        action: 'denied',
        resourceType: 'permission',
        resourceId: permission,
        ip: req.ip,
      });
      res.status(403).json({ error: `Forbidden: requires ${permission}` });
      return;
    }
    next();
  };
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const message = err instanceof Error ? err.message : String(err);
  logger.error('request error', { path: req.path, error: message });
  res.status(500).json({ error: message });
}
