import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WebhooksService } from '../webhooks/webhooks.service';

/**
 * Human review queue: FLAGGED items wait here. Approve -> ALLOWED,
 * reject -> BLOCKED; either way the item source becomes HUMAN, an audit
 * row is written and the tenant gets a fresh webhook.
 */
@Injectable()
export class ReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhooksService,
  ) {}

  async listOpen(take = 50) {
    return this.prisma.reviewTask.findMany({
      where: { status: 'OPEN' },
      include: { item: { include: { tenant: { select: { id: true, name: true } } } } },
      orderBy: { createdAt: 'asc' },
      take: Math.min(take, 200),
    });
  }

  async decide(taskId: string, reviewerId: string, approve: boolean, notes?: string) {
    const task = await this.prisma.reviewTask.findUnique({
      where: { id: taskId },
      include: { item: true },
    });
    if (!task) throw new NotFoundException('Review task not found');
    if (task.status !== 'OPEN') throw new BadRequestException('Task already decided');

    const decision = approve ? 'ALLOWED' : 'BLOCKED';
    await this.prisma.$transaction([
      this.prisma.reviewTask.update({
        where: { id: task.id },
        data: {
          status: approve ? 'APPROVED' : 'REJECTED',
          reviewerId,
          notes,
          decidedAt: new Date(),
        },
      }),
      this.prisma.moderationItem.update({
        where: { id: task.itemId },
        data: { status: decision, decision, source: 'HUMAN', decidedAt: new Date() },
      }),
      this.prisma.decisionAudit.create({
        data: {
          itemId: task.itemId,
          stage: 'human-review',
          outcome: decision,
          detail: { reviewerId, notes: notes ?? null },
        },
      }),
    ]);
    await this.webhooks.notifyDecision(task.itemId);
    return this.prisma.reviewTask.findUnique({
      where: { id: task.id },
      include: { item: true },
    });
  }
}
