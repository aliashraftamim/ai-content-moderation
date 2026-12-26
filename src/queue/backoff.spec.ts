import { backoffMs, MAX_JOB_ATTEMPTS, MAX_WEBHOOK_ATTEMPTS } from './backoff';

describe('backoffMs', () => {
  it('doubles per attempt from a 5s base', () => {
    expect(backoffMs(1)).toBe(5_000);
    expect(backoffMs(2)).toBe(10_000);
    expect(backoffMs(3)).toBe(20_000);
    expect(backoffMs(4)).toBe(40_000);
  });

  it('caps at 10 minutes', () => {
    expect(backoffMs(20)).toBe(600_000);
  });

  it('attempt caps are sane', () => {
    expect(MAX_JOB_ATTEMPTS).toBeGreaterThan(1);
    expect(MAX_WEBHOOK_ATTEMPTS).toBeGreaterThan(MAX_JOB_ATTEMPTS);
  });
});
