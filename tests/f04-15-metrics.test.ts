import { describe, it, expect } from 'vitest';
import { createMetrics } from '@/lib/observability/metrics';
describe('F04.15 telemetry ring safety', () => {
  it('preserves newer buckets against delayed observations', () => {
    const m = createMetrics();
    m.record('GET /api/health', 200, 5, 600000);
    m.record('GET /api/health', 500, 5, 300000);
    m.recordInternal('AUDIT_WRITE_FAILED', 600000);
    m.recordInternal('AUDIT_WRITE_FAILED', 300000);
    expect(m.snapshot(600000).totals.requests).toBe(1);
    expect(m.snapshot(600000).totals.serverErrors).toBe(0);
    expect(m.snapshot(600000).internalFailures[0].count).toBe(1);
  });
  it('rejects invalid dates and backwards log windows', () => {
    const m = createMetrics();
    m.record('GET /api/health', 200, 5, 9e15);
    expect(m.snapshot().lastHealth).toBeNull();
    expect(m.allowLog(600000)).toBe(true);
    expect(m.allowLog(300000)).toBe(false);
    expect(m.allowLog(NaN)).toBe(false);
  });
});
