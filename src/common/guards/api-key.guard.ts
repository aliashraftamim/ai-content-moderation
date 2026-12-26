import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';

/**
 * Client auth: `x-api-key` header. Only the SHA-256 hash is stored, so a
 * database leak does not leak usable keys. Tenant lookups are cached in
 * Redis for 60s (fail-open: a Redis outage just hits Postgres).
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const key = request.headers['x-api-key'];
    if (!key || typeof key !== 'string') {
      throw new UnauthorizedException('Missing x-api-key header');
    }
    const hash = createHash('sha256').update(key).digest('hex');
    const cacheKey = `tenant:key:${hash}`;
    let tenant = await this.redis.getJson<any>(cacheKey);
    if (!tenant) {
      tenant = await this.prisma.tenant.findUnique({ where: { apiKeyHash: hash } });
      if (tenant) await this.redis.setJson(cacheKey, tenant, 60);
    }
    if (!tenant || !tenant.isActive) {
      throw new UnauthorizedException('Invalid API key');
    }
    request.tenant = tenant;
    return true;
  }
}
