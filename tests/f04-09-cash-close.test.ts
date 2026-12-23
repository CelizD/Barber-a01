import { describe, it, expect } from 'vitest';
import { cashCloseDiscrepancy } from '../src/modules/pos/cash';
describe('cash close integer bounds', () => {
  it('accounts for signed adjustments', () => { expect(cashCloseDiscrepancy(1000, 1200, -200)).toBe(0); });
  it('rejects overflowing differences', () => { expect(() => cashCloseDiscrepancy(2147483647, 0, -1)).toThrow(); });
  it('rejects invalid aggregates', () => { expect(() => cashCloseDiscrepancy(0, 2147483648, 0)).toThrow(); });
});
