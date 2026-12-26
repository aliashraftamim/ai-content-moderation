import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminJwtGuard } from '../common/guards/admin-jwt.guard';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';

@ApiTags('stats')
@ApiBearerAuth()
@UseGuards(AdminJwtGuard)
@Controller('stats')
export class StatsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  @Get()
  async stats() {
    const [byStatus, bySource, openReviews, llmCost, queue] = await Promise.all([
      this.prisma.moderationItem.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.moderationItem.groupBy({ by: ['source'], _count: { _all: true } }),
      this.prisma.reviewTask.count({ where: { status: 'OPEN' } }),
      this.prisma.decisionAudit.aggregate({
        where: { stage: 'llm' },
        _sum: { costEstimateUsd: true },
        _avg: { latencyMs: true },
        _count: { _all: true },
      }),
      this.queue.depths(),
    ]);
    return {
      itemsByStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
      itemsBySource: Object.fromEntries(
        bySource.map((r) => [r.source ?? 'undecided', r._count._all]),
      ),
      openReviewTasks: openReviews,
      llm: {
        calls: llmCost._count._all,
        totalCostEstimateUsd: llmCost._sum.costEstimateUsd ?? 0,
        avgLatencyMs: llmCost._avg.latencyMs ?? null,
      },
      queue,
    };
  }
}
