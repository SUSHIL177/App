import { Router } from 'express';
import { getDb, newId } from '../../db/database.js';
import { createSessionToken, hashPassword, hashToken, verifyPassword } from '../../security/crypto.js';
import { audit } from '../../security/audit.js';
import { authenticate, requirePermission, type AuthUser } from '../middleware.js';
import { config } from '../../config.js';
import type { Role } from '../../security/rbac.js';

export const authRouter = Router();

authRouter.post('/login', (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };
  if (!username || !password) {
    res.status(400).json({ error: 'username and password required' });
    return;
  }
  const db = getDb();
  const user = db.prepare(`SELECT * FROM users WHERE username = ?`).get(username) as
    | { id: string; username: string; password_hash: string; role: Role; display_name: string; disabled: number }
    | undefined;

  if (!user || user.disabled === 1 || !verifyPassword(password, user.password_hash)) {
    audit({ actor: username, action: 'login_failed', resourceType: 'user', ip: req.ip });
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const { token, tokenHash } = createSessionToken();
  const expiresAt = new Date(Date.now() + config.sessionTtlSec * 1000).toISOString();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`).run(tokenHash, user.id, expiresAt);
  audit({ userId: user.id, actor: user.username, action: 'login', resourceType: 'user', resourceId: user.id, ip: req.ip });

  res.json({
    token,
    expiresAt,
    user: { id: user.id, username: user.username, displayName: user.display_name, role: user.role },
  });
});

authRouter.get('/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

authRouter.post('/logout', authenticate, (req, res) => {
  const header = req.headers.authorization!;
  hashToken(header.slice(7));
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(header.slice(7)));
  audit({ userId: req.user!.id, actor: req.user!.username, action: 'logout', resourceType: 'user', ip: req.ip });
  res.json({ ok: true });
});

/** Admin-only user management */
authRouter.post('/users', authenticate, requirePermission('security:write'), (req, res) => {
  const { username, password, role, displayName } = req.body as {
    username?: string;
    password?: string;
    role?: Role;
    displayName?: string;
  };
  if (!username || !password || !role) {
    res.status(400).json({ error: 'username, password, role required' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters' });
    return;
  }
  const db = getDb();
  try {
    const id = newId('usr');
    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, username, displayName ?? username, hashPassword(password), role);
    audit({ userId: req.user!.id, actor: req.user!.username, action: 'user_created', resourceType: 'user', resourceId: id, detail: { username, role }, ip: req.ip });
    res.status(201).json({ id, username, role });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'create failed' });
  }
});

authRouter.get('/users', authenticate, requirePermission('security:read'), (_req, res) => {
  const db = getDb();
  const users = db
    .prepare(`SELECT id, username, display_name, role, disabled, created_at FROM users ORDER BY username`)
    .all();
  res.json({ users });
});
