import { evaluateExpression, interpolateDeep } from '../engine/expression.js';
import { AdapterError, type AdapterResult, type AutomationAdapter, type ExecutionContext } from './types.js';

/**
 * Data transformation & validation adapter (pure, no I/O).
 * Used for field mapping, re-shaping payloads, and inline assertions
 * between application steps.
 */
export class TransformAdapter implements AutomationAdapter {
  readonly type = 'transform';

  operations(): string[] {
    return ['transform.map', 'transform.filter', 'transform.template', 'transform.assert', 'transform.coalesce'];
  }

  async execute(req: { operation: string; inputs: Record<string, unknown> }, ctx: ExecutionContext): Promise<AdapterResult> {
    const { operation, inputs } = req;
    const root = ctx.runContext;

    switch (operation) {
      case 'transform.map': {
        const source = inputs.source;
        const mapping = inputs.mapping as Record<string, string> | undefined;
        const out: Record<string, unknown> = {};
        if (mapping) {
          for (const [key, expr] of Object.entries(mapping)) {
            // Mapping values are expressions evaluated with `source` bound as `it`
            const local = { ...root, it: source };
            out[key] = evaluateExpression(expr, local);
          }
        }
        return { output: { data: out } };
      }
      case 'transform.filter': {
        const list = Array.isArray(inputs.list) ? inputs.list : [];
        const predicate = String(inputs.predicate ?? 'true');
        const kept = list.filter((item) => {
          const local = { ...root, it: item };
          return evaluateExpression(predicate, local) === true;
        });
        return { output: { list: kept, count: kept.length } };
      }
      case 'transform.template': {
        const template = String(inputs.template ?? '');
        const data = interpolateDeep(template, root);
        return { output: { text: String(data) } };
      }
      case 'transform.assert': {
        const expression = String(inputs.expression ?? '');
        const message = String(inputs.message ?? `Assertion failed: ${expression}`);
        let passed: boolean;
        try {
          passed = evaluateExpression(expression, root) === true;
        } catch (err) {
          throw new AdapterError({
            classification: 'business_rule',
            retryable: false,
            message: `Assertion error in "${expression}": ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        if (!passed) {
          throw new AdapterError({
            classification: 'business_rule',
            retryable: false,
            message,
            details: { expression },
          });
        }
        return { output: { passed: true, expression } };
      }
      case 'transform.coalesce': {
        const candidates = Array.isArray(inputs.values) ? inputs.values : [inputs.values];
        const value = candidates.find((v) => v !== null && v !== undefined && v !== '') ?? inputs.default ?? null;
        return { output: { value } };
      }
      default:
        throw new AdapterError({ classification: 'config', retryable: false, message: `Unknown transform operation ${operation}` });
    }
  }
}
