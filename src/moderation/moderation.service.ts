import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Tenant } from '@prisma/client';
import { PipelineService } from '../pipeline/pipeline.service';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';

export interface SubmitInput {
  externalId?: string;
  text?: string;
  imageUrl?: string;
  metadata?: Record<string, unknown>;
  /** true = decide inline and return the verdict; false (default) = queue + webhook. */
  sync?: boolean;
}

@Injectable()
export class ModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly pipeline: PipelineService,
  ) {}

  async submit(tenant: Tenant, input: SubmitInput) {
    if (!input.text && !input.imageUrl) {
      throw new BadRequestException('Provide text and/or imageUrl');
    }
    const contentType =
      input.text && input.imageUrl ? 'TEXT_AND_IMAGE' : input.imageUrl ? 'IMAGE' : 'TEXT';
    const item = await this.prisma.moderationItem.create({
      data: {
        tenantId: tenant.id,
        externalId: input.externalId,
        contentType,
        text: input.text,
        imageUrl: input.imageUrl,
        metadata: input.metadata as any,
      },
    });

    if (input.sync) {
      await this.pipeline.processItem(item.id);
      return this.getForTenant(tenant.id, item.id);
    }
    await this.queue.enqueue({ type: 'moderate', itemId: item.id });
    return { id: item.id, status: item.status, externalId: item.externalId };
  }

  async getForTenant(tenantId: string, id: string) {
    const item = await this.prisma.moderationItem.findFirst({
      where: { id, tenantId },
      include: { audits: { orderBy: { createdAt: 'asc' } }, reviewTask: true },
    });
    if (!item) throw new NotFoundException('Item not found');
    return item;
  }

  async listForTenant(tenantId: string, status?: string, take = 50) {
    return this.prisma.moderationItem.findMany({
      where: { tenantId, ...(status ? { status: status as any } : {}) },
      orderBy: { createdAt: 'desc' },
      take: Math.min(take, 200),
    });
  }
}
