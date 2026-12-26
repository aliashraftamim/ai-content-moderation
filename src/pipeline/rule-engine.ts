import { PolicyConfig, RuleHit, RuleResult } from './pipeline.types';

/**
 * Stage 1: fast, free, deterministic rule checks. Runs before the LLM so
 * obvious abuse never costs a model call, and so the LLM receives the rule
 * hits as context for borderline content.
 *
 * Hard hits (tenant blocklist) block immediately. Soft hits (link spam,
 * shouting, contact-info leakage, repetition) raise a risk score that is
 * combined with the LLM verdict.
 */
const URL_RE = /https?:\/\/[^\s]+|www\.[^\s]+/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PHONE_RE = /(?:\+?\d[\s-]?){9,15}\d/;
const REPEAT_RE = /(.)\1{7,}/;
const MONEY_RE = /\b(free money|double your|guaranteed income|wire transfer|gift cards?|crypto giveaway)\b/i;

export function runRules(
  input: { text?: string | null; imageUrl?: string | null },
  policy: PolicyConfig,
): RuleResult {
  const hits: RuleHit[] = [];
  const text = (input.text ?? '').trim();
  const lower = text.toLowerCase();

  for (const term of policy.blocklist) {
    if (term && lower.includes(term.toLowerCase())) {
      hits.push({
        rule: 'blocklist',
        severity: 'hard',
        detail: `Matched tenant blocklist term "${term}"`,
        score: 0.99,
      });
    }
  }

  if (text.length > 0 && text.length < 3) {
    hits.push({ rule: 'too-short', severity: 'soft', detail: 'Text under 3 characters', score: 0.2 });
  }
  if (text.length > 5000) {
    hits.push({ rule: 'too-long', severity: 'soft', detail: 'Text over 5000 characters', score: 0.3 });
  }

  const urls = text.match(URL_RE) ?? [];
  if (urls.length >= 3) {
    hits.push({
      rule: 'link-spam',
      severity: 'soft',
      detail: `${urls.length} links in one submission`,
      score: Math.min(0.4 + urls.length * 0.1, 0.9),
    });
  } else if (urls.length > 0 && text.length < 80) {
    hits.push({ rule: 'link-only', severity: 'soft', detail: 'Short text that is mostly a link', score: 0.45 });
  }

  if (EMAIL_RE.test(text) || PHONE_RE.test(text)) {
    hits.push({
      rule: 'contact-info',
      severity: 'soft',
      detail: 'Contains email address or phone number (off-platform contact)',
      score: 0.5,
    });
  }

  const letters = text.replace(/[^a-zA-Z]/g, '');
  if (letters.length >= 20) {
    const capsRatio = letters.replace(/[^A-Z]/g, '').length / letters.length;
    if (capsRatio > 0.7) {
      hits.push({ rule: 'shouting', severity: 'soft', detail: 'Over 70% uppercase', score: 0.35 });
    }
  }

  if (REPEAT_RE.test(text)) {
    hits.push({ rule: 'repetition', severity: 'soft', detail: 'Repeated character run', score: 0.3 });
  }

  if (MONEY_RE.test(text)) {
    hits.push({ rule: 'scam-phrase', severity: 'soft', detail: 'Known scam/money phrase', score: 0.65 });
  }

  if (input.imageUrl && !/^https:\/\//i.test(input.imageUrl)) {
    hits.push({ rule: 'insecure-image-url', severity: 'soft', detail: 'Image URL is not HTTPS', score: 0.4 });
  }

  const hardBlock = hits.some((h) => h.severity === 'hard');
  const soft = hits.filter((h) => h.severity === 'soft');
  // Noisy-or aggregation: independent soft signals compound but cap below 1.
  const softScore = soft.length
    ? 1 - soft.reduce((acc, h) => acc * (1 - h.score), 1)
    : 0;
  const riskScore = hardBlock ? 0.99 : Math.min(softScore, 0.95);

  return { hits, riskScore, hardBlock };
}
