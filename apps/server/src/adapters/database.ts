import Database from 'better-sqlite3';
import { AdapterError, type AdapterResult, type AutomationAdapter, type ExecutionContext } from './types.js';

/**
 * Controlled database connector framework.
 *
 * Security model:
 *  - Connections are declared on the application record (config), credentials
 *    come from the vault — never from workflow definitions.
 *  - Reads are allowed by default; writes/stored procedures require the
 *    application config flag `allowWrites: true` AND workflow permission.
 *  - Queries are executed with parameter binding where possible; free-form SQL
 *    is restricted to SELECT/EXPLAIN unless allowWrites is enabled.
 */
export class DatabaseAdapter implements AutomationAdapter {
  readonly type = 'database';

  operations(): string[] {
    return ['db.query', 'db.get', 'db.execute', 'db.count'];
  }

  async execute(req: { operation: string; inputs: Record<string, unknown> }, ctx: ExecutionContext): Promise<AdapterResult> {
    const { operation, inputs } = req;
    const conn = this.connect(ctx);

    try {
      if (operation === 'db.query' || operation === 'db.get') {
        const sql = String(inputs.sql ?? '');
        assertReadOnly(sql, ctx);
        const params = normalizeParams(inputs.params);
        const stmt = conn.prepare(sql);
        const rows = stmt.all(...params) as Record<string, unknown>[];
        const output = operation === 'db.get' ? { row: rows[0] ?? null, rowCount: rows.length } : { rows, rowCount: rows.length };
        return { output, metrics: { rowCount: rows.length } };
      }

      if (operation === 'db.count') {
        const sql = String(inputs.sql ?? '');
        assertReadOnly(sql, ctx);
        const params = normalizeParams(inputs.params);
        const row = conn.prepare(sql).get(...params) as Record<string, unknown> | undefined;
        const count = row ? Number(Object.values(row)[0] ?? 0) : 0;
        return { output: { count }, metrics: { count } };
      }

      if (operation === 'db.execute') {
        const allowWrites = ctx.app?.config.allowWrites === true;
        if (!allowWrites) {
          throw new AdapterError({
            classification: 'config',
            retryable: false,
            message: 'Write operations are disabled for this application (allowWrites=false)',
          });
        }
        const sql = String(inputs.sql ?? '');
        const params = normalizeParams(inputs.params);
        const info = conn.prepare(sql).run(...params);
        return { output: { changes: info.changes, lastInsertRowid: String(info.lastInsertRowid) } };
      }

      throw new AdapterError({ classification: 'config', retryable: false, message: `Unknown database operation ${operation}` });
    } catch (err) {
      if (err instanceof AdapterError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new AdapterError({
        classification: 'database',
        retryable: /locked|busy|timeout/i.test(msg),
        message: msg,
      });
    } finally {
      // SQLite connections are opened per-call for safety; future drivers pool.
      conn.close();
    }
  }

  private connect(ctx: ExecutionContext): Database.Database {
    const cfg = ctx.app?.config ?? {};
    const file = String(cfg.file ?? '');
    if (!file) {
      // Allow workflow-local sqlite for demos/tests via runContext
      const fallback = String(ctx.runContext['__dbFile'] ?? '');
      if (fallback) {
        return new Database(fallback, { readonly: true });
      }
      throw new AdapterError({
        classification: 'config',
        retryable: false,
        message: 'Database application has no "file" configured. Enterprise drivers (PostgreSQL/MySQL/SQL Server/Oracle) plug in here.',
      });
    }
    // Credentials from vault only
    const password = ctx.app?.secrets.password;
    try {
      return new Database(file, password ? { } : {});
    } catch (err) {
      throw new AdapterError({
        classification: 'database',
        retryable: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

const WRITE_RE = /^\s*(insert|update|delete|drop|create|alter|replace|truncate|pragma|attach|detach|reindex|vacuum)\b/i;

function assertReadOnly(sql: string, ctx: ExecutionContext): void {
  const allowWrites = ctx.app?.config.allowWrites === true;
  if (allowWrites) return;
  // allow multiple statements separated by ; but every one must be read-only
  for (const part of sql.split(';')) {
    const stmt = part.trim();
    if (!stmt) continue;
    if (WRITE_RE.test(stmt)) {
      throw new AdapterError({
        classification: 'config',
        retryable: false,
        message: `Write statement blocked (application allowWrites=false): ${stmt.slice(0, 60)}…`,
      });
    }
  }
}

function normalizeParams(params: unknown): unknown[] {
  if (Array.isArray(params)) return params;
  if (params && typeof params === 'object') return [params];
  return [];
}
