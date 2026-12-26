import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { backoffMs, MAX_WEBHOOK_ATTEMPTS } from '../queue/backoff';
import { QueueService } from '../queue/queue.service';
import { signPayload } from './hmac';

/**
 * Decision webhooks: when an item is decided (or a human overrides it),
 * POST the verdict to the tenant's webhook URL, HMAC-signed, with retries
 * and exponential backoff via the queue. Every attempt is recorded.
 */
@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.queue.register('webhook', async (job) => {
      if (job.deliveryId) await this.deliver(job.deliveryId);
    });
  }

  async notifyDecision(itemId: string): Promise<void> {
    const item = await this.prisma.moderationItem.findUnique({
      where: { id: itemId },
      include: { tenant: true },
    });
    if (!item?.tenant.webhookUrl) return;
    const delivery = await this.prisma.webhookDelivery.create({
      data: {
        itemId: item.id,
        url: item.tenant.webhookUrl,
        payload: {
          event: 'moderation.decided',
          itemId: item.id,
          externalId: item.externalId,
          status: item.status,
          decision: item.decision,
          confidence: item.confidence,
          categories: item.categories,
          reasons: item.reasons,
          source: item.source,
          decidedAt: item.decidedAt?.toISOString() ?? null,
        },
      },
    });
    await this.queue.enqueue({ type: 'webhook', itemId: item.id, deliveryId: delivery.id });
  }

  async deliver(deliveryId: string): Promise<void> {
    const delivery = await this.prisma.webhookDelivery.findUnique({
      where: { id: deliveryId },
      include: { item: { include: { tenant: true } } },
    });
    if (!delivery || delivery.status === 'DELIVERED') return; // idempotent

    const rawBody = JSON.stringify(delivery.payload);
    const secret = delivery.item.tenant.webhookSecret ?? '';
    const signature = signPayload(secret, rawBody, Math.floor(Date.now() / 1000));
    const attempt = delivery.attempts + 1;

    try {
      const res = await fetch(delivery.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mod-signature': signature,
          'x-mod-delivery': delivery.id,
        },
        body: rawBody,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`Receiver HTTP ${res.status}`);
      await this.prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: { status: 'DELIVERED', attempts: attempt, deliveredAt: new Date(), lastError: null },
      });
    } catch (err) {
      const exhausted = attempt >= MAX_WEBHOOK_ATTEMPTS;
      await this.prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: exhausted ? 'FAILED' : 'PENDING',
          attempts: attempt,
          lastError: (err as Error).message,
          nextRetryAt: exhausted ? null : new Date(Date.now() + backoffMs(attempt)),
        },
      });
      if (!exhausted) {
        // Requeue through the delayed set by throwing into queue retry,
        // but cap by delivery attempts, not job attempts.
        this.logger.warn(`Webhook ${delivery.id} attempt ${attempt} failed, will retry`);
        throw err;
      }
    }
  }
}
