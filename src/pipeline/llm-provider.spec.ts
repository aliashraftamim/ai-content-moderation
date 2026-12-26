import { MockLlmProvider } from './llm-provider';

describe('MockLlmProvider', () => {
  const provider = new MockLlmProvider();
  const categories = ['spam', 'harassment', 'hate', 'sexual', 'violence', 'scam'];

  it('scores clean text near zero with no categories', async () => {
    const v = await provider.classify({
      text: 'Handmade wooden chair, pickup only.',
      categories,
      ruleHits: [],
    });
    expect(v.confidence).toBeLessThan(0.1);
    expect(v.categories).toHaveLength(0);
    expect(v.costEstimateUsd).toBe(0);
    expect(v.model).toBe('mock-lexicon-v1');
  });

  it('is deterministic and escalates with scam signals', async () => {
    const input = {
      text: 'Winner! Send gift cards to unlock your reward, guaranteed!',
      categories,
      ruleHits: [],
    };
    const a = await provider.classify(input);
    const b = await provider.classify(input);
    expect(a.confidence).toBe(b.confidence);
    expect(a.confidence).toBeGreaterThan(0.7);
    expect(a.categories).toContain('scam');
  });

  it('only reports categories enabled in the tenant policy', async () => {
    const v = await provider.classify({
      text: 'Winner, click here, buy now!',
      categories: ['harassment'],
      ruleHits: [],
    });
    expect(v.categories).toHaveLength(0);
  });
});
