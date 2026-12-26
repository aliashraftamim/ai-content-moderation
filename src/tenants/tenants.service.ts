import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Creates a tenant and returns the API key ONCE; only its hash is stored. */
  async create(name: string, webhookUrl?: string) {
    const apiKey = `mod_${randomBytes(24).toString('hex')}`;
    const webhookSecret = `whsec_${randomBytes(24).toString('hex')}`;
    const tenant = await this.prisma.tenant.create({
      data: {
        name,
        apiKeyHash: createHash('sha256').update(apiKey).digest('hex'),
        apiKeyPrefix: apiKey.slice(0, 12),
        webhookUrl,
        webhookSecret,
        policy: { create: {} },
      },
      include: { policy: true },
    });
    return { tenant: this.publicTenant(tenant), apiKey, webhookSecret };
  }

  async list() {
    const tenants = await this.prisma.tenant.findMany({
      include: { policy: true },
      orderBy: { createdAt: 'desc' },
    });
    return tenants.map((t) => this.publicTenant(t));
  }

  async updatePolicy(tenantId: string, patch: Record<string, unknown>) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('Tenant not found');
    const policy = await this.prisma.policy.upsert({
      where: { tenantId },
      update: patch as any,
      create: { tenantId, ...(patch as any) },
    });
    await this.redis.del(`tenant:key:${tenant.apiKeyHash}`);
    return policy;
  }

  async getPolicy(tenantId: string) {
    const policy = await this.prisma.policy.findUnique({ where: { tenantId } });
    if (!policy) throw new NotFoundException('Policy not found');
    return policy;
  }

  private publicTenant<T extends { apiKeyHash: string; webhookSecret: string | null }>(t: T) {
    const rest: Record<string, unknown> = { ...t };
    delete rest.apiKeyHash;
    delete rest.webhookSecret;
    return rest;
  }
}
