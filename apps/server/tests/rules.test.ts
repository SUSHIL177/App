import { describe, expect, it } from 'vitest';
import { reconcile, runValidationRules } from '../src/rules/engine.js';

describe('validation rules engine', () => {
  const context = {
    steps: {
      ship: { output: { status: 'Shipped', tracking: 'TRK-1' } },
      refund: { output: { status: 'Completed', amount: 50, approved: 50 } },
    },
  };

  it('passes rules that hold', () => {
    const results = runValidationRules(
      [
        {
          id: 'tracking-required',
          expression: `steps.ship.output.status != 'Shipped' || exists(steps.ship.output.tracking)`,
          message: 'Tracking number required when shipped',
        },
      ],
      context,
    );
    expect(results[0]!.passed).toBe(true);
  });

  it('fails rules that do not hold with message', () => {
    const results = runValidationRules(
      [
        {
          id: 'amount-match',
          expression: `steps.refund.output.amount == steps.refund.output.approved + 1`,
          message: 'Refund amount must match approved amount',
        },
      ],
      context,
    );
    expect(results[0]!.passed).toBe(false);
    expect(results[0]!.message).toBe('Refund amount must match approved amount');
    expect(results[0]!.severity).toBe('error');
  });

  it('captures expression errors as failures', () => {
    const results = runValidationRules([{ id: 'bad', expression: 'nope(' }], context);
    expect(results[0]!.passed).toBe(false);
    expect(results[0]!.message).toMatch(/expression error/);
  });
});

describe('cross-system reconciliation', () => {
  it('finds matching fields', () => {
    const { matched, mismatches } = reconcile(
      { order: { id: 'A1', total: 100 } },
      { order: { id: 'A1', total: 100 } },
      [
        { name: 'orderId', sourcePath: 'order.id', targetPath: 'order.id' },
        { name: 'total', sourcePath: 'order.total', targetPath: 'order.total' },
      ],
    );
    expect(matched).toBe(2);
    expect(mismatches).toHaveLength(0);
  });

  it('reports value mismatches and missing fields', () => {
    const { mismatches } = reconcile(
      { order: { id: 'A1', total: 100 } },
      { order: { id: 'A1', total: 90, status: 'Open' } },
      [
        { name: 'total', sourcePath: 'order.total', targetPath: 'order.total' },
        { name: 'status', sourcePath: 'order.status', targetPath: 'order.status' },
        { name: 'missing', sourcePath: 'nope', targetPath: 'nope' },
      ],
    );
    expect(mismatches.map((m) => m.reason)).toEqual(['value_mismatch', 'missing_source', 'missing_source']);
  });

  it('honors numeric tolerance', () => {
    const { mismatches } = reconcile(
      { a: 100.005 },
      { a: 100 },
      [{ name: 'amt', sourcePath: 'a', targetPath: 'a', tolerance: 0.01 }],
    );
    expect(mismatches).toHaveLength(0);
  });
});
