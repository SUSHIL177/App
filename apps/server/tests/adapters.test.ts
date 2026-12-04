import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const TMP = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'uap-adapter-test-'));
process.env.UAP_DATA_DIR = TMP;
process.env.UAP_VAULT_KEY = 'test-vault-key-not-for-production';
process.env.UAP_LOG_LEVEL = 'error';
process.env.UAP_FILE_ROOT = path.join(TMP, 'files');

const { getDb, closeDb } = await import('../src/db/database.js');
const { ApiAdapter } = await import('../src/adapters/api.js');
const { FileAdapter } = await import('../src/adapters/file.js');
const { EdiAdapter, parseEdi } = await import('../src/adapters/edi.js');
const { assertEgressAllowed, AdapterError } = await import('../src/adapters/types.js');

let server: http.Server;
let baseUrl: string;

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    executionId: 'exec_test',
    environment: 'dev',
    actor: 'tester',
    runContext: {},
    app: null,
    signal: new AbortController().signal,
    egressAllowlist: [] as string[],
    ...overrides,
  } as any;
}

beforeAll(async () => {
  getDb();
  server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'active', nested: { id: 42 } }));
    } else if (req.url === '/fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'boom' }));
    } else if (req.url === '/slow') {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ done: true }));
      }, 300);
    } else {
      res.writeHead(404);
      res.end('nf');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('API adapter', () => {
  const adapter = new ApiAdapter();

  it('performs GET and extracts fields', async () => {
    const res = await adapter.execute(
      {
        operation: 'http.request',
        inputs: { url: `${baseUrl}/ok`, method: 'GET', expectStatus: 200, extract: { id: 'nested.id', st: 'status' } },
      },
      ctx(),
    );
    expect(res.output.status).toBe(200);
    expect((res.output.extracted as any).id).toBe(42);
    expect((res.output.extracted as any).st).toBe('active');
  });

  it('throws retryable error on 500', async () => {
    await expect(
      adapter.execute({ operation: 'http.request', inputs: { url: `${baseUrl}/fail`, method: 'GET' } }, ctx()),
    ).rejects.toSatisfy((e: unknown) => e instanceof AdapterError && e.info.retryable === true);
  });

  it('times out slow requests', async () => {
    await expect(
      adapter.execute({ operation: 'http.request', inputs: { url: `${baseUrl}/slow`, method: 'GET', timeoutMs: 50 } }, ctx()),
    ).rejects.toSatisfy((e: unknown) => e instanceof AdapterError && e.info.classification === 'timeout');
  });

  it('blocks non-allowlisted hosts', async () => {
    await expect(
      adapter.execute(
        { operation: 'http.request', inputs: { url: 'https://evil.example.com/x', method: 'GET' } },
        ctx({ egressAllowlist: ['api.trusted.com'] }),
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof AdapterError && /Egress blocked/.test(e.message));
  });

  it('assertEgressAllowed allows subdomains of allowlisted hosts', () => {
    expect(() => assertEgressAllowed('https://api.trusted.com/v1', ['trusted.com'])).not.toThrow();
    expect(() => assertEgressAllowed('https://trusted.com.evil.io/v1', ['trusted.com'])).toThrow();
  });
});

describe('File adapter', () => {
  const adapter = new FileAdapter();

  it('writes and reads inside the sandbox', async () => {
    await adapter.execute({ operation: 'file.write', inputs: { path: 'a/test.txt', content: 'hello' } }, ctx());
    const read = await adapter.execute({ operation: 'file.read', inputs: { path: 'a/test.txt' } }, ctx());
    expect(read.output.content).toBe('hello');
  });

  it('blocks path traversal outside sandbox', async () => {
    await expect(adapter.execute({ operation: 'file.read', inputs: { path: '../../etc/passwd' } }, ctx())).rejects.toThrow(
      /escapes sandbox/,
    );
  });

  it('parses CSV', async () => {
    const res = await adapter.execute(
      { operation: 'file.parse_csv', inputs: { content: 'id,name\n1,Alpha\n2,Beta' } },
      ctx(),
    );
    expect(res.output.rowCount).toBe(2);
    expect((res.output.rows as any[])[1]).toEqual({ id: '2', name: 'Beta' });
  });
});

describe('EDI adapter', () => {
  const adapter = new EdiAdapter();

  const sample =
    'ISA*00*          *00*          *ZZ*SENDER         *ZZ*RECEIVER       *240101*1200*U*00401*000000001*0*P*>~GS*SE*SENDER*RECEIVER*20240101*1200*1*X*004010~ST*943*0001~W15*N~SE*3*0001~GE*1*1~IEA*1*000000001~';

  it('parses envelopes and transaction types', () => {
    const doc = parseEdi(sample, {});
    expect(doc.transactionTypes).toContain('943');
    expect(doc.controlNumber).toBe('000000001');
    expect(doc.segments[0]![0]).toBe('ISA');
  });

  it('validates well-formed documents', async () => {
    const res = await adapter.execute({ operation: 'edi.validate', inputs: { content: sample } }, ctx());
    expect(res.output.valid).toBe(true);
  });

  it('detects structural errors', async () => {
    const broken = sample.replace('~SE*3*0001~', '~SE*9*0001~');
    const res = await adapter.execute({ operation: 'edi.validate', inputs: { content: broken } }, ctx());
    expect(res.output.valid).toBe(false);
    expect((res.output.errors as string[]).length).toBeGreaterThan(0);
  });

  it('extracts elements from a segment', async () => {
    const res = await adapter.execute(
      { operation: 'edi.extract', inputs: { content: sample, segment: 'ST', elementIndex: 1 } },
      ctx(),
    );
    expect(res.output.values).toEqual(['943']);
  });
});
