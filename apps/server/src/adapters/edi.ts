import { AdapterError, type AdapterResult, type AutomationAdapter, type ExecutionContext } from './types.js';

/**
 * EDI / integration adapter — generic, partner-agnostic.
 *
 * Parses and generates EDI envelopes (ISA/GS/ST … SE/GE/IEA) using a
 * configurable segment terminator and element separator. No specific
 * partner or implementation guide is hardcoded; mappings are supplied
 * by the workflow or connector config.
 *
 * Initial reference support: X12 transaction sets (e.g. 943, 944, 850, 810)
 * identified purely by their ST*01 code.
 */

export interface EdiConfig {
  elementSeparator?: string; // default '*'
  segmentTerminator?: string; // default '~'
  componentSeparator?: string; // default ':'
}

export class EdiAdapter implements AutomationAdapter {
  readonly type = 'edi';

  operations(): string[] {
    return ['edi.parse', 'edi.generate', 'edi.validate', 'edi.extract'];
  }

  async execute(req: { operation: string; inputs: Record<string, unknown> }, _ctx: ExecutionContext): Promise<AdapterResult> {
    const { operation, inputs } = req;
    const cfg: EdiConfig = {
      elementSeparator: String(inputs.elementSeparator ?? '*'),
      segmentTerminator: String(inputs.segmentTerminator ?? '~'),
      componentSeparator: String(inputs.componentSeparator ?? ':'),
    };

    switch (operation) {
      case 'edi.parse': {
        const raw = String(inputs.content ?? '');
        const doc = parseEdi(raw, cfg);
        const output: Record<string, unknown> = {
          segments: doc.segments,
          transactionTypes: doc.transactionTypes,
          controlNumber: doc.controlNumber,
        };
        return { output };
      }
      case 'edi.generate': {
        const segments = inputs.segments as string[][] | undefined;
        const doc = inputs.document as { segments: string[][] } | undefined;
        const raw = generateEdi(segments ?? doc?.segments ?? [], cfg);
        return { output: { content: raw, bytes: Buffer.byteLength(raw) } };
      }
      case 'edi.validate': {
        const raw = String(inputs.content ?? '');
        const doc = parseEdi(raw, cfg);
        const errors: string[] = [];
        const hasIsa = doc.segments[0]?.[0] === 'ISA';
        const hasIea = doc.segments[doc.segments.length - 1]?.[0] === 'IEA';
        if (!hasIsa) errors.push('Missing ISA envelope');
        if (!hasIea) errors.push('Missing IEA trailer');
        const stCount = doc.segments.filter((s) => s[0] === 'ST').length;
        const seCount = doc.segments.filter((s) => s[0] === 'SE').length;
        if (stCount !== seCount) errors.push(`ST/SE count mismatch: ${stCount} vs ${seCount}`);
        // Segment count check inside each SE
        for (let i = 0; i < doc.segments.length; i++) {
          const seg = doc.segments[i]!;
          if (seg[0] === 'SE') {
            const claimed = Number(seg[1]);
            const actual = i - findStIndex(doc.segments, i) + 1;
            if (claimed !== actual) errors.push(`SE segment count ${claimed} != actual ${actual}`);
          }
        }
        return { output: { valid: errors.length === 0, errors, transactionTypes: doc.transactionTypes, segmentCount: doc.segments.length } };
      }
      case 'edi.extract': {
        const raw = String(inputs.content ?? '');
        const doc = parseEdi(raw, cfg);
        const segmentId = String(inputs.segment ?? '');
        const matches = doc.segments.filter((s) => s[0] === segmentId);
        const index = inputs.elementIndex !== undefined ? Number(inputs.elementIndex) : 1;
        const values = matches.map((s) => s[index] ?? null);
        return { output: { values, count: values.length } };
      }
      default:
        throw new AdapterError({ classification: 'config', retryable: false, message: `Unknown EDI operation ${operation}` });
    }
  }
}

export interface ParsedEdi {
  segments: string[][];
  transactionTypes: string[];
  controlNumber: string | null;
}

export function parseEdi(raw: string, cfg: EdiConfig): ParsedEdi {
  const text = raw.replace(/\r\n|\r|\n/g, '');
  if (!text.trim()) {
    throw new AdapterError({ classification: 'edi', retryable: false, message: 'Empty EDI content' });
  }
  const el = cfg.elementSeparator ?? '*';
  const st = cfg.segmentTerminator ?? '~';
  const parts = text.split(st).map((s) => s.trim()).filter(Boolean);
  const segments = parts.map((seg) => seg.split(el));
  const transactionTypes = segments.filter((s) => s[0] === 'ST').map((s) => s[1] ?? '');
  const isa = segments.find((s) => s[0] === 'ISA');
  const controlNumber = isa?.[13] ?? null;
  return { segments, transactionTypes, controlNumber };
}

export function generateEdi(segments: string[][], cfg: EdiConfig): string {
  const el = cfg.elementSeparator ?? '*';
  const st = cfg.segmentTerminator ?? '~';
  return segments.map((s) => s.join(el)).join(st) + st;
}

function findStIndex(segments: string[][], before: number): number {
  for (let i = before; i >= 0; i--) {
    if (segments[i]?.[0] === 'ST') return i;
  }
  return 0;
}
