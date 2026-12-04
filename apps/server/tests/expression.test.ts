import { describe, expect, it } from 'vitest';
import { evaluateCondition, evaluateExpression, interpolate, interpolateDeep } from '../src/engine/expression.js';

describe('expression engine', () => {
  const ctx = {
    inputs: { orderId: 'ORD-1', qty: 5, amount: 99.5 },
    steps: {
      s1: { output: { status: 'shipped', tracking: 'TRACK123', total: 100 } },
      s2: { output: { status: null } },
    },
    vars: { flag: true, list: [1, 2, 3] },
  };

  it('reads nested paths', () => {
    expect(evaluateExpression('steps.s1.output.status', ctx)).toBe('shipped');
    expect(evaluateExpression('inputs.qty', ctx)).toBe(5);
    expect(evaluateExpression('steps.s2.output.status', ctx)).toBeNull();
  });

  it('evaluates comparisons', () => {
    expect(evaluateCondition(`steps.s1.output.status == 'shipped'`, ctx)).toBe(true);
    expect(evaluateCondition(`inputs.qty > 3`, ctx)).toBe(true);
    expect(evaluateCondition(`inputs.amount >= 100`, ctx)).toBe(false);
    expect(evaluateCondition(`steps.s1.output.status == 'pending'`, ctx)).toBe(false);
  });

  it('evaluates logical operators and grouping', () => {
    expect(evaluateCondition(`vars.flag && inputs.qty > 3`, ctx)).toBe(true);
    expect(evaluateCondition(`!vars.flag || inputs.orderId == 'ORD-1'`, ctx)).toBe(true);
    expect(evaluateCondition(`(1 == 2) || (3 > 2)`, ctx)).toBe(true);
  });

  it('supports functions', () => {
    expect(evaluateExpression(`len(vars.list)`, ctx)).toBe(3);
    expect(evaluateExpression(`upper('abc')`, ctx)).toBe('ABC');
    expect(evaluateExpression(`default(steps.s2.output.status, 'unknown')`, ctx)).toBe('unknown');
    expect(evaluateExpression(`contains(vars.list, 2)`, ctx)).toBe(true);
    expect(evaluateExpression(`round(99.456, 2)`, ctx)).toBe(99.46);
  });

  it('rejects unknown functions and bad syntax', () => {
    expect(() => evaluateExpression(`eval('1')`, ctx)).toThrow(/Unknown function/);
    expect(() => evaluateExpression(`1 +`, ctx)).toThrow();
  });

  it('interpolates whole-template values with types preserved', () => {
    expect(interpolate(`{{ inputs.qty }}`, ctx)).toBe(5);
    expect(interpolate(`{{ steps.s1.output }}`, ctx)).toEqual({ status: 'shipped', tracking: 'TRACK123', total: 100 });
  });

  it('interpolates embedded strings', () => {
    expect(interpolate(`Order {{ inputs.orderId }} is {{ steps.s1.output.status }}`, ctx)).toBe(
      'Order ORD-1 is shipped',
    );
  });

  it('deep-interpolates nested input structures', () => {
    const out = interpolateDeep(
      { url: '/orders/{{ inputs.orderId }}', meta: { n: '{{ inputs.qty }}' }, static: 42 },
      ctx,
    );
    expect(out).toEqual({ url: '/orders/ORD-1', meta: { n: 5 }, static: 42 });
  });
});
