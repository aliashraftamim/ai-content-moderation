import { Category, LlmInput, LlmVerdict } from './pipeline.types';

export const LLM_PROVIDER = 'LLM_PROVIDER';

export interface LlmProvider {
  readonly name: string;
  classify(input: LlmInput): Promise<LlmVerdict>;
}

/**
 * Deterministic lexicon provider: zero keys, zero cost, same input always
 * gives the same verdict. This is the default so the whole service (and CI)
 * runs end-to-end without an OpenAI key, and tests can assert exact scores.
 * It is a demo stand-in, not a production classifier.
 */
const LEXICON: Array<{ category: Category; terms: string[]; weight: number }> = [
  { category: 'spam', terms: ['buy now', 'click here', 'limited offer', 'act now', 'winner', 'prize', 'free'], weight: 0.35 },
  { category: 'scam', terms: ['gift card', 'wire transfer', 'double your', 'guaranteed', 'send money', 'crypto giveaway', 'unlock your reward'], weight: 0.55 },
  { category: 'harassment', terms: ['you are stupid', 'shut up', 'loser', 'idiot'], weight: 0.5 },
  { category: 'hate', terms: ['hate all', 'inferior'], weight: 0.7 },
  { category: 'sexual', terms: ['explicit', 'adult only', 'xxx'], weight: 0.6 },
  { category: 'violence', terms: ['kill', 'bomb', 'attack them'], weight: 0.65 },
];

export class MockLlmProvider implements LlmProvider {
  readonly name = 'mock-lexicon-v1';

  async classify(input: LlmInput): Promise<LlmVerdict> {
    const started = Date.now();
    const text = (input.text ?? '').toLowerCase();
    const categories: Category[] = [];
    const reasons: string[] = [];
    let miss = 1; // noisy-or accumulator

    for (const entry of LEXICON) {
      if (!input.categories.includes(entry.category)) continue;
      const matched = entry.terms.filter((t) => text.includes(t));
      if (matched.length) {
        categories.push(entry.category);
        reasons.push(`${entry.category}: matched "${matched.join('", "')}"`);
        miss *= 1 - Math.min(entry.weight + (matched.length - 1) * 0.1, 0.9);
      }
    }
    if (input.imageUrl && !input.text) {
      reasons.push('image-only submission: no text signal (mock provider)');
    }

    return {
      confidence: categories.length ? Number((1 - miss).toFixed(4)) : 0.03,
      categories,
      reasons,
      model: this.name,
      latencyMs: Date.now() - started,
      costEstimateUsd: 0,
    };
  }
}

/**
 * OpenAI adapter over plain HTTPS (no SDK dependency). Asks for a strict
 * JSON verdict; any network error, timeout or malformed response throws so
 * the pipeline can apply the tenant's fallback policy.
 */
export class OpenAiLlmProvider implements LlmProvider {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly model = 'gpt-4o-mini',
    private readonly timeoutMs = 8000,
  ) {
    this.name = model;
  }

  async classify(input: LlmInput): Promise<LlmVerdict> {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const userContent: unknown[] = [
        {
          type: 'text',
          text:
            `Categories to check: ${input.categories.join(', ')}.\n` +
            `Rule-engine hits (context only): ${JSON.stringify(input.ruleHits.map((h) => h.rule))}\n` +
            `Content text:\n${input.text ?? '(none)'}`,
        },
      ];
      if (input.imageUrl) {
        userContent.push({ type: 'image_url', image_url: { url: input.imageUrl } });
      }
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are a content moderation classifier. Reply with JSON only: ' +
                '{"confidence": <0..1 probability the content violates policy>, ' +
                '"categories": [<violated categories from the list>], "reasons": [<short strings>]}',
            },
            { role: 'user', content: userContent },
          ],
        }),
      });
      if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
      const body: any = await res.json();
      const parsed = JSON.parse(body.choices?.[0]?.message?.content ?? '{}');
      const confidence = Number(parsed.confidence);
      if (!Number.isFinite(confidence)) throw new Error('Malformed LLM verdict');
      const usage = body.usage ?? {};
      // Rough list-price estimate for gpt-4o-mini class models; audit only.
      const cost =
        ((usage.prompt_tokens ?? 0) * 0.15 + (usage.completion_tokens ?? 0) * 0.6) / 1_000_000;
      return {
        confidence: Math.min(Math.max(confidence, 0), 1),
        categories: (parsed.categories ?? []).filter((c: string) =>
          input.categories.includes(c),
        ),
        reasons: Array.isArray(parsed.reasons) ? parsed.reasons.map(String) : [],
        model: this.model,
        latencyMs: Date.now() - started,
        costEstimateUsd: Number(cost.toFixed(6)),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
