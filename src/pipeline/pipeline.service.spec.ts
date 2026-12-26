import { LlmProvider } from './llm-provider';
import { PipelineService } from './pipeline.service';

/**
 * Pipeline behaviour with a mocked DB/queue/webhook and a controllable LLM:
 * hard rule blocks skip the LLM, LLM failure applies the tenant failMode,
 * flagged items open a review task, decided items are not reprocessed.
 */
function makePipeline(llm: LlmProvider, itemOverrides: Record<string, unknown> = {}) {
  const item: any = {
    id: 'item-1',
    tenantId: 'tenant-1',
    status: 'PENDING',
    text: 'A perfectly normal listing',
    imageUrl: null,
    ...itemOverrides,
  };
  const prisma: any = {
    moderationItem: {
      findUnique: jest.fn(async () => item),
      update: jest.fn(async ({ data }: any) => Object.assign(item, data)),
    },
    policy: {
      findUnique: jest.fn(async () => ({
        flagThreshold: 0.5,
        blockThreshold: 0.85,
        categories: ['spam', 'scam'],
        blocklist: ['free-money-now'],
        failMode: 'REVIEW',
      })),
    },
    decisionAudit: { create: jest.fn(async () => ({})) },
    reviewTask: { upsert: jest.fn(async () => ({})) },
  };
  const queue: any = { register: jest.fn(), enqueue: jest.fn() };
  const webhooks: any = { notifyDecision: jest.fn(async () => undefined) };
  const service = new PipelineService(prisma, queue, webhooks, llm);
  return { service, prisma, webhooks, item };
}

const okLlm = (confidence: number): LlmProvider => ({
  name: 'test-llm',
  classify: jest.fn(async () => ({
    confidence,
    categories: confidence > 0.5 ? (['spam'] as any) : [],
    reasons: [],
    model: 'test-llm',
    latencyMs: 5,
    costEstimateUsd: 0.0001,
  })),
});

describe('PipelineService', () => {
  it('allows clean content via LLM and notifies the webhook', async () => {
    const { service, item, webhooks } = makePipeline(okLlm(0.05));
    await service.processItem('item-1');
    expect(item.status).toBe('ALLOWED');
    expect(item.source).toBe('LLM');
    expect(webhooks.notifyDecision).toHaveBeenCalledWith('item-1');
  });

  it('hard rule block skips the LLM entirely (cost control)', async () => {
    const llm = okLlm(0.05);
    const { service, item } = makePipeline(llm, { text: 'go to free-money-now' });
    await service.processItem('item-1');
    expect(item.status).toBe('BLOCKED');
    expect(item.source).toBe('RULE');
    expect(llm.classify).not.toHaveBeenCalled();
  });

  it('flagged verdict opens a human review task', async () => {
    const { service, item, prisma } = makePipeline(okLlm(0.62));
    await service.processItem('item-1');
    expect(item.status).toBe('FLAGGED');
    expect(prisma.reviewTask.upsert).toHaveBeenCalled();
  });

  it('LLM failure falls back to REVIEW (flag, never silently allow)', async () => {
    const down: LlmProvider = {
      name: 'down-llm',
      classify: jest.fn(async () => {
        throw new Error('timeout');
      }),
    };
    const { service, item, prisma } = makePipeline(down);
    await service.processItem('item-1');
    expect(item.status).toBe('FLAGGED');
    expect(item.source).toBe('FALLBACK');
    const stages = prisma.decisionAudit.create.mock.calls.map((c: any) => c[0].data.stage);
    expect(stages).toEqual(['rules', 'fallback']);
  });

  it('does not reprocess an already-decided item (at-least-once queue)', async () => {
    const llm = okLlm(0.05);
    const { service } = makePipeline(llm, { status: 'ALLOWED' });
    await service.processItem('item-1');
    expect(llm.classify).not.toHaveBeenCalled();
  });
});
