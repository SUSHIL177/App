/** Structured logging with sensitive-field masking. No external telemetry. */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const minLevel: number =
  LEVEL_ORDER[(process.env.UAP_LOG_LEVEL as LogLevel) ?? 'info'] ?? 20;

const SENSITIVE_KEY_RE =
  /(password|passwd|secret|token|authorization|api[-_]?key|credential|cookie|session|private[-_]?key)/i;

const EMAIL_RE = /([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const CARD_RE = /\b(?:\d[ -]*?){13,16}\b/g;

/** Mask values that look sensitive. Applied to every log payload. */
export function maskValue(value: unknown, keyHint = ''): unknown {
  if (value === null || value === undefined) return value;
  if (SENSITIVE_KEY_RE.test(keyHint)) return '***';
  if (typeof value === 'string') {
    return value.replace(EMAIL_RE, (_m, user: string, domain: string) => `${user[0]}***@${domain}`).replace(
      CARD_RE,
      (m) => `${m.replace(/\D/g, '').slice(-4).padStart(m.length, '*')}`,
    );
  }
  if (Array.isArray(value)) return value.map((v) => maskValue(v, keyHint));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = maskValue(v, k);
    return out;
  }
  return value;
}

function emit(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
  if (LEVEL_ORDER[level] < minLevel) return;
  const record: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...(fields ? (maskValue(fields) as Record<string, unknown>) : {}),
  };
  const line = JSON.stringify(record);
  if (level === 'error') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}

export const logger = {
  debug: (msg: string, fields?: Record<string, unknown>) => emit('debug', msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => emit('info', msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => emit('warn', msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => emit('error', msg, fields),
};
