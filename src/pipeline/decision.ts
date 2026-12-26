import { Decision, PolicyConfig } from './pipeline.types';

/**
 * Combine rule-stage risk with the LLM confidence and apply the tenant's
 * thresholds. Rule risk can only raise the effective confidence, never
 * lower it: a clean LLM verdict does not erase a strong rule signal.
 */
export function effectiveConfidence(llmConfidence: number, ruleRisk: number): number {
  return Math.max(llmConfidence, ruleRisk * 0.9);
}

export function decide(confidence: number, policy: PolicyConfig): Decision {
  if (confidence >= policy.blockThreshold) return 'BLOCKED';
  if (confidence >= policy.flagThreshold) return 'FLAGGED';
  return 'ALLOWED';
}

/** What to do when the LLM is unavailable, per tenant policy. */
export function fallbackDecision(ruleRisk: number, policy: PolicyConfig): Decision {
  // A strong rule signal still blocks even without the LLM.
  if (ruleRisk >= policy.blockThreshold) return 'BLOCKED';
  switch (policy.failMode) {
    case 'FAIL_OPEN':
      return 'ALLOWED';
    case 'FAIL_CLOSED':
      return 'BLOCKED';
    case 'REVIEW':
    default:
      return 'FLAGGED';
  }
}
