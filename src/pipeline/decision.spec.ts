import { decide, effectiveConfidence, fallbackDecision } from './decision';
import { PolicyConfig } from './pipeline.types';

const policy: PolicyConfig = {
  flagThreshold: 0.5,
  blockThreshold: 0.85,
  categories: ['spam'],
  blocklist: [],
  failMode: 'REVIEW',
};

describe('decide', () => {
  it('allows below flag threshold, flags in between, blocks at/above block threshold', () => {
    expect(decide(0.1, policy)).toBe('ALLOWED');
    expect(decide(0.5, policy)).toBe('FLAGGED');
    expect(decide(0.84, policy)).toBe('FLAGGED');
    expect(decide(0.85, policy)).toBe('BLOCKED');
    expect(decide(0.99, policy)).toBe('BLOCKED');
  });

  it('respects per-tenant thresholds', () => {
    const strict = { ...policy, flagThreshold: 0.3, blockThreshold: 0.6 };
    expect(decide(0.4, strict)).toBe('FLAGGED');
    expect(decide(0.4, policy)).toBe('ALLOWED');
  });
});

describe('effectiveConfidence', () => {
  it('rule risk can raise but never lower the LLM confidence', () => {
    expect(effectiveConfidence(0.2, 0.9)).toBeCloseTo(0.81);
    expect(effectiveConfidence(0.9, 0.1)).toBe(0.9);
    expect(effectiveConfidence(0.03, 0)).toBe(0.03);
  });
});

describe('fallbackDecision (LLM down)', () => {
  it('REVIEW flags for a human by default', () => {
    expect(fallbackDecision(0.1, policy)).toBe('FLAGGED');
  });

  it('FAIL_OPEN allows, FAIL_CLOSED blocks', () => {
    expect(fallbackDecision(0.1, { ...policy, failMode: 'FAIL_OPEN' })).toBe('ALLOWED');
    expect(fallbackDecision(0.1, { ...policy, failMode: 'FAIL_CLOSED' })).toBe('BLOCKED');
  });

  it('strong rule risk blocks regardless of fail mode', () => {
    expect(fallbackDecision(0.95, { ...policy, failMode: 'FAIL_OPEN' })).toBe('BLOCKED');
  });
});
