import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { decide, effectiveConfidence, fallbackDecision } from './decision';
import { LLM_PROVIDER, LlmProvider } from './llm-provider';
import { Decision, PolicyConfig } from './pipeline.types';
import { runRules } from './rule-engine';

const DEFAULT_POLICY: PolicyConfig = {
  flagThreshold: 0.5,
  blockThreshold: 0.85,
  categories: ['spam', 'harassment', 'hate', 'sexual', 'violence', 'scam'],
  blocklist: [],
  failMode: 'REVIEW',
};

/**
 * The moderation pipeline:
 *   1. rule checks (free, deterministic) — hard hit blocks, LLM skipped
 *   2. LLM verdict (provider interface: mock or OpenAI)
 *   3. threshold decision per tenant policy
 *   4. FLAGGED items open a human review task
 * Every stage writes a DecisionAudit row. If the LLM throws, the tenant's
 * failMode decides (REVIEW default: flag for a human, never silently allow).
 */
@Injectable()
export class PipelineService implements OnModuleInit {
  private readonly logger = new Logger(PipelineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly webhooks: WebhooksService,
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
  ) {}

  onModuleInit() {
    this.queue.register('moderate', async (job) => {
      await this.processItem(job.itemId);
    });
  }

  async policyFor(tenantId: string): Promise<PolicyConfig> {
    const policy = await this.prisma.policy.findUnique({ where: { tenantId } });
    if (!policy) return DEFAULT_POLICY;
    return {
      flagThreshold: policy.flagThreshold,
      blockThreshold: policy.blockThreshold,
      categories: (policy.categories as string[]) ?? DEFAULT_POLICY.categories,
      blocklist: (policy.blocklist as string[]) ?? [],
      failMode: policy.failMode,
    };
  }

  async processItem(itemId: string): Promise<void> {
    const item = await this.prisma.moderationItem.findUnique({ where: { id: itemId } });
    if (!item || (item.status !== 'PENDING' && item.status !== 'PROCESSING')) {
      return; // idempotent: already decided (queue is at-least-once)
    }
    await this.prisma.moderationItem.update({
      where: { id: item.id },
      data: { status: 'PROCESSING' },
    });
    const policy = await this.policyFor(item.tenantId);

    // Stage 1: rules
    const rulesStarted = Date.now();
    const rules = runRules(item, policy);
    await this.audit(item.id, 'rules', rules.hardBlock ? 'BLOCKED' : 'PASS', {
      ruleHits: rules.hits as any,
      latencyMs: Date.now() - rulesStarted,
      detail: { riskScore: rules.riskScore },
    });
    if (rules.hardBlock) {
      await this.finalize(item.id, 'BLOCKED', {
        confidence: rules.riskScore,
        categories: ['spam'],
        reasons: rules.hits.map((h) => h.detail),
        source: 'RULE',
      });
      return;
    }

    // Stage 2: LLM verdict
    try {
      const verdict = await this.llm.classify({
        text: item.text,
        imageUrl: item.imageUrl,
        categories: policy.categories,
        ruleHits: rules.hits,
      });
      const confidence = effectiveConfidence(verdict.confidence, rules.riskScore);
      const decision = decide(confidence, policy);
      await this.audit(item.id, 'llm', decision, {
        model: verdict.model,
        latencyMs: verdict.latencyMs,
        costEstimateUsd: verdict.costEstimateUsd,
        detail: {
          llmConfidence: verdict.confidence,
          ruleRisk: rules.riskScore,
          effectiveConfidence: confidence,
          categories: verdict.categories,
        },
      });
      await this.finalize(item.id, decision, {
        confidence,
        categories: verdict.categories,
        reasons: verdict.reasons,
        source: 'LLM',
      });
    } catch (err) {
      // Stage 2 fallback: LLM down/timeout/malformed.
      const decision = fallbackDecision(rules.riskScore, policy);
      this.logger.warn(`LLM failed for item ${item.id}: ${(err as Error).message} -> ${decision}`);
      await this.audit(item.id, 'fallback', decision, {
        model: this.llm.name,
        detail: { error: (err as Error).message, failMode: policy.failMode, ruleRisk: rules.riskScore },
      });
      await this.finalize(item.id, decision, {
        confidence: rules.riskScore,
        categories: [],
        reasons: [`LLM unavailable; applied ${policy.failMode} fallback`],
        source: 'FALLBACK',
      });
    }
  }

  private async finalize(
    itemId: string,
    decision: Decision,
    fields: {
      confidence: number;
      categories: string[];
      reasons: string[];
      source: 'RULE' | 'LLM' | 'FALLBACK' | 'HUMAN';
    },
  ): Promise<void> {
    await this.prisma.moderationItem.update({
      where: { id: itemId },
      data: {
        status: decision,
        decision,
        confidence: fields.confidence,
        categories: fields.categories,
        reasons: fields.reasons,
        source: fields.source,
        decidedAt: new Date(),
      },
    });
    if (decision === 'FLAGGED') {
      await this.prisma.reviewTask.upsert({
        where: { itemId },
        update: {},
        create: { itemId },
      });
    }
    await this.webhooks.notifyDecision(itemId);
  }

  private async audit(
    itemId: string,
    stage: string,
    outcome: string,
    extra: {
      ruleHits?: any;
      model?: string;
      latencyMs?: number;
      costEstimateUsd?: number;
      detail?: any;
    } = {},
  ): Promise<void> {
    await this.prisma.decisionAudit.create({
      data: { itemId, stage, outcome, ...extra },
    });
  }
}
