import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis/redis.service';
import { backoffMs, MAX_JOB_ATTEMPTS } from './backoff';

export interface QueueJob {
  type: 'moderate' | 'webhook';
  itemId: string;
  deliveryId?: string;
  attempt: number;
  enqueuedAt: string;
}

export type JobHandler = (job: QueueJob) => Promise<void>;

const READY = 'mod:queue:ready';
const DELAYED = 'mod:queue:delayed';
const DEAD = 'mod:queue:dead';

/**
 * Small Redis-backed job queue (lists + a delayed sorted set) instead of a
 * queue library: enough for moderation + webhook jobs, with retries,
 * exponential backoff and a dead-letter list. Handlers register by type;
 * the worker loop runs in-process and can be disabled with
 * QUEUE_WORKER_ENABLED=false (e.g. to run workers as separate processes).
 *
 * Delivery is at-least-once: handlers must be idempotent (moderation
 * re-checks item status, webhook delivery re-checks delivery status).
 */
@Injectable()
export class QueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private running = false;

  constructor(
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  register(type: QueueJob['type'], handler: JobHandler) {
    this.handlers.set(type, handler);
  }

  async enqueue(job: Omit<QueueJob, 'attempt' | 'enqueuedAt'> & { attempt?: number }): Promise<void> {
    const full: QueueJob = {
      ...job,
      attempt: job.attempt ?? 1,
      enqueuedAt: new Date().toISOString(),
    };
    await this.redis.client.rpush(READY, JSON.stringify(full));
  }

  private async enqueueDelayed(job: QueueJob, delayMs: number): Promise<void> {
    await this.redis.client.zadd(DELAYED, Date.now() + delayMs, JSON.stringify(job));
  }

  async depths(): Promise<{ ready: number; delayed: number; dead: number }> {
    try {
      const [ready, delayed, dead] = await Promise.all([
        this.redis.client.llen(READY),
        this.redis.client.zcard(DELAYED),
        this.redis.client.llen(DEAD),
      ]);
      return { ready, delayed, dead };
    } catch {
      return { ready: -1, delayed: -1, dead: -1 };
    }
  }

  onModuleInit() {
    if (this.config.get<string>('QUEUE_WORKER_ENABLED', 'true') === 'false') {
      this.logger.log('Queue worker disabled by QUEUE_WORKER_ENABLED=false');
      return;
    }
    this.running = true;
    void this.loop();
  }

  onModuleDestroy() {
    this.running = false;
  }

  private async promoteDelayed(): Promise<void> {
    const due = await this.redis.client.zrangebyscore(DELAYED, 0, Date.now());
    for (const raw of due) {
      const removed = await this.redis.client.zrem(DELAYED, raw);
      if (removed) await this.redis.client.rpush(READY, raw);
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        await this.promoteDelayed();
        const popped = await this.redis.client.blpop(READY, 2);
        if (!popped) continue;
        const job = JSON.parse(popped[1]) as QueueJob;
        await this.process(job);
      } catch (err) {
        if (this.running) {
          this.logger.warn(`Queue loop error: ${(err as Error).message}`);
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }
  }

  private async process(job: QueueJob): Promise<void> {
    const handler = this.handlers.get(job.type);
    if (!handler) {
      this.logger.error(`No handler for job type ${job.type}, dead-lettering`);
      await this.redis.client.rpush(DEAD, JSON.stringify(job));
      return;
    }
    try {
      await handler(job);
    } catch (err) {
      this.logger.warn(
        `Job ${job.type}:${job.itemId} attempt ${job.attempt} failed: ${(err as Error).message}`,
      );
      if (job.attempt >= MAX_JOB_ATTEMPTS) {
        await this.redis.client.rpush(DEAD, JSON.stringify(job));
      } else {
        await this.enqueueDelayed({ ...job, attempt: job.attempt + 1 }, backoffMs(job.attempt));
      }
    }
  }
}
