export type Category =
  | 'spam'
  | 'harassment'
  | 'hate'
  | 'sexual'
  | 'violence'
  | 'scam';

export interface PolicyConfig {
  flagThreshold: number;
  blockThreshold: number;
  categories: string[];
  blocklist: string[];
  failMode: 'REVIEW' | 'FAIL_OPEN' | 'FAIL_CLOSED';
}

export interface RuleHit {
  rule: string;
  severity: 'soft' | 'hard';
  detail: string;
  /** 0..1 contribution to the rule-stage risk score. */
  score: number;
}

export interface RuleResult {
  hits: RuleHit[];
  /** Highest hard-hit score, or aggregated soft score. 0..1 */
  riskScore: number;
  /** True when a hard rule fired: block immediately, skip the LLM (cost control). */
  hardBlock: boolean;
}

export interface LlmVerdict {
  /** Probability the content violates policy, 0..1. */
  confidence: number;
  categories: Category[];
  reasons: string[];
  model: string;
  latencyMs: number;
  costEstimateUsd: number;
}

export interface LlmInput {
  text?: string | null;
  imageUrl?: string | null;
  categories: string[];
  ruleHits: RuleHit[];
}

export type Decision = 'ALLOWED' | 'FLAGGED' | 'BLOCKED';
