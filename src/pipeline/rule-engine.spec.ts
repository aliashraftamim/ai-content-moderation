import { PolicyConfig } from './pipeline.types';
import { runRules } from './rule-engine';

const policy: PolicyConfig = {
  flagThreshold: 0.5,
  blockThreshold: 0.85,
  categories: ['spam', 'scam'],
  blocklist: ['free-money-now'],
  failMode: 'REVIEW',
};

describe('runRules', () => {
  it('passes clean text with zero risk', () => {
    const r = runRules({ text: 'Selling a used bicycle in good condition.' }, policy);
    expect(r.hits).toHaveLength(0);
    expect(r.riskScore).toBe(0);
    expect(r.hardBlock).toBe(false);
  });

  it('hard-blocks blocklist terms case-insensitively', () => {
    const r = runRules({ text: 'Visit FREE-MONEY-NOW today' }, policy);
    expect(r.hardBlock).toBe(true);
    expect(r.riskScore).toBeGreaterThanOrEqual(0.99);
    expect(r.hits[0].rule).toBe('blocklist');
  });

  it('flags link spam as a soft hit', () => {
    const r = runRules(
      { text: 'see https://a.example https://b.example https://c.example https://d.example' },
      policy,
    );
    expect(r.hardBlock).toBe(false);
    expect(r.hits.map((h) => h.rule)).toContain('link-spam');
    expect(r.riskScore).toBeGreaterThan(0.5);
  });

  it('detects contact info and scam phrases, compounding soft risk', () => {
    const r = runRules(
      { text: 'Double your money, email me at seller@example.com for details' },
      policy,
    );
    const rules = r.hits.map((h) => h.rule);
    expect(rules).toContain('contact-info');
    expect(rules).toContain('scam-phrase');
    expect(r.riskScore).toBeGreaterThan(0.65);
    expect(r.riskScore).toBeLessThanOrEqual(0.95);
  });

  it('detects shouting and repetition', () => {
    const r = runRules({ text: 'BUY THIS AMAZING PRODUCT RIGHT NOWWWWWWWWW' }, policy);
    const rules = r.hits.map((h) => h.rule);
    expect(rules).toContain('shouting');
    expect(rules).toContain('repetition');
  });

  it('flags non-HTTPS image URLs', () => {
    const r = runRules({ imageUrl: 'http://example.com/pic.jpg' }, policy);
    expect(r.hits.map((h) => h.rule)).toContain('insecure-image-url');
  });
});
