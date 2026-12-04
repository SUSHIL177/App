import fs from 'node:fs/promises';
import path from 'node:path';
import { AdapterError, type AdapterResult, type AutomationAdapter, type ExecutionContext } from './types.js';

/**
 * File & document automation adapter.
 * All file access is confined to a sandbox root to satisfy restricted file access.
 */
const SANDBOX_ROOT = path.resolve(process.cwd(), process.env.UAP_FILE_ROOT ?? './data/files');

export class FileAdapter implements AutomationAdapter {
  readonly type = 'file';

  operations(): string[] {
    return ['file.read', 'file.write', 'file.list', 'file.exists', 'file.compare', 'file.parse_csv', 'file.parse_json'];
  }

  async execute(req: { operation: string; inputs: Record<string, unknown> }, _ctx: ExecutionContext): Promise<AdapterResult> {
    const { operation, inputs } = req;
    switch (operation) {
      case 'file.read': {
        const p = this.resolve(String(inputs.path ?? ''));
        const content = await fs.readFile(p, 'utf8');
        return { output: { path: p, content, bytes: Buffer.byteLength(content) } };
      }
      case 'file.write': {
        const p = this.resolve(String(inputs.path ?? ''));
        const content = typeof inputs.content === 'string' ? inputs.content : JSON.stringify(inputs.content ?? '', null, 2);
        await fs.mkdir(path.dirname(p), { recursive: true });
        await fs.writeFile(p, content, 'utf8');
        return { output: { path: p, bytes: Buffer.byteLength(content), written: true } };
      }
      case 'file.list': {
        const dir = this.resolve(String(inputs.path ?? '.'));
        const entries = await fs.readdir(dir, { withFileTypes: true });
        return {
          output: {
            entries: entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory() })),
          },
        };
      }
      case 'file.exists': {
        const p = this.resolve(String(inputs.path ?? ''));
        try {
          await fs.access(p);
          return { output: { exists: true } };
        } catch {
          return { output: { exists: false } };
        }
      }
      case 'file.compare': {
        const a = await fs.readFile(this.resolve(String(inputs.pathA ?? '')), 'utf8');
        const b = await fs.readFile(this.resolve(String(inputs.pathB ?? '')), 'utf8');
        const equal = a === b;
        return { output: { equal, bytesA: a.length, bytesB: b.length, firstDifference: equal ? null : firstDiff(a, b) } };
      }
      case 'file.parse_csv': {
        const content =
          typeof inputs.content === 'string' ? inputs.content : await fs.readFile(this.resolve(String(inputs.path ?? '')), 'utf8');
        const delimiter = String(inputs.delimiter ?? ',');
        const rows = parseCsv(content, delimiter);
        return { output: { rows, rowCount: rows.length } };
      }
      case 'file.parse_json': {
        const content =
          typeof inputs.content === 'string' ? inputs.content : await fs.readFile(this.resolve(String(inputs.path ?? '')), 'utf8');
        return { output: { data: JSON.parse(content) } };
      }
      default:
        throw new AdapterError({ classification: 'config', retryable: false, message: `Unknown file operation ${operation}` });
    }
  }

  /** Jail all paths inside the sandbox root. */
  private resolve(rel: string): string {
    if (!rel) throw new AdapterError({ classification: 'config', retryable: false, message: 'file path required' });
    const abs = path.resolve(SANDBOX_ROOT, rel.replace(/^[/\\]+/, ''));
    const rootWithSep = SANDBOX_ROOT.endsWith(path.sep) ? SANDBOX_ROOT : SANDBOX_ROOT + path.sep;
    if (abs !== SANDBOX_ROOT && !abs.startsWith(rootWithSep)) {
      throw new AdapterError({
        classification: 'file',
        retryable: false,
        message: `Path escapes sandbox root: ${rel}`,
      });
    }
    return abs;
  }
}

function parseCsv(content: string, delimiter: string): Record<string, string>[] {
  const lines = content.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const header = splitCsvLine(lines[0]!, delimiter);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line, delimiter);
    const row: Record<string, string> = {};
    header.forEach((h, i) => {
      row[h] = cells[i] ?? '';
    });
    return row;
  });
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function firstDiff(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return n;
}
