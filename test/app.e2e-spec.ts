import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { createHash } from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';

/**
 * E2E with mocked Postgres/Redis and the deterministic mock LLM provider:
 * the full HTTP surface (API-key auth, sync moderation, admin JWT, review
 * queue) runs with zero external services.
 */
describe('AI Content Moderation (e2e)', () => {
  let app: INestApplication;
  const apiKey = 'mod_e2e_key_1234567890';
  const tenant: any = {
    id: 'tenant-1',
    name: 'E2E Tenant',
    apiKeyHash: createHash('sha256').update(apiKey).digest('hex'),
    apiKeyPrefix: apiKey.slice(0, 12),
    webhookUrl: null,
    webhookSecret: null,
    isActive: true,
  };
  const items = new Map<string, any>();
  const reviewTasks = new Map<string, any>();
  let seq = 0;

  const prismaMock: any = {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $queryRaw: jest.fn(async () => [{ '?column?': 1 }]),
    $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
    tenant: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.apiKeyHash === tenant.apiKeyHash || where.id === tenant.id ? tenant : null,
      ),
    },
    policy: {
      findUnique: jest.fn(async () => ({
        id: 'policy-1',
        tenantId: tenant.id,
        flagThreshold: 0.5,
        blockThreshold: 0.85,
        categories: ['spam', 'harassment', 'hate', 'sexual', 'violence', 'scam'],
        blocklist: ['free-money-now'],
        failMode: 'REVIEW',
      })),
    },
    moderationItem: {
      create: jest.fn(async ({ data }: any) => {
        const item = { id: `item-${++seq}`, status: 'PENDING', createdAt: new Date(), ...data };
        items.set(item.id, item);
        return item;
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const item = items.get(where.id);
        return item ? { ...item, tenant } : null;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        const item = items.get(where.id);
        return item && item.tenantId === where.tenantId
          ? { ...item, audits: [], reviewTask: reviewTasks.get(item.id) ?? null }
          : null;
      }),
      findMany: jest.fn(async () => [...items.values()]),
      update: jest.fn(async ({ where, data }: any) => {
        const item = items.get(where.id);
        Object.assign(item, data);
        return item;
      }),
      groupBy: jest.fn(async () => []),
    },
    decisionAudit: {
      create: jest.fn(async () => ({})),
      aggregate: jest.fn(async () => ({
        _sum: { costEstimateUsd: 0 },
        _avg: { latencyMs: null },
        _count: { _all: 0 },
      })),
    },
    reviewTask: {
      upsert: jest.fn(async ({ where, create }: any) => {
        const task = { id: `task-${where.itemId}`, status: 'OPEN', ...create };
        reviewTasks.set(where.itemId, task);
        return task;
      }),
      findMany: jest.fn(async () =>
        [...reviewTasks.values()]
          .filter((t) => t.status === 'OPEN')
          .map((t) => ({ ...t, item: { ...items.get(t.itemId), tenant } })),
      ),
      findUnique: jest.fn(async ({ where }: any) => {
        const task = [...reviewTasks.values()].find((t) => t.id === where.id);
        return task ? { ...task, item: items.get(task.itemId) } : null;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const task = [...reviewTasks.values()].find((t) => t.id === where.id);
        Object.assign(task, data);
        return task;
      }),
      count: jest.fn(async () => 0),
    },
    adminUser: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.email === 'admin@example.com'
          ? {
              id: 'admin-1',
              email: where.email,
              passwordHash: await bcrypt.hash('admin12345', 4),
              role: 'ADMIN',
            }
          : null,
      ),
    },
    webhookDelivery: { create: jest.fn(async () => ({ id: 'delivery-1' })) },
  };

  const redisMock: any = {
    client: {
      rpush: jest.fn(async () => 1),
      llen: jest.fn(async () => 0),
      zcard: jest.fn(async () => 0),
    },
    getJson: jest.fn(async () => null),
    setJson: jest.fn(async () => undefined),
    del: jest.fn(async () => undefined),
    incrementWindow: jest.fn(async () => 1),
    ping: jest.fn(async () => true),
    onModuleDestroy: jest.fn(),
  };

  beforeAll(async () => {
    process.env.QUEUE_WORKER_ENABLED = 'false';
    process.env.LLM_PROVIDER = 'mock';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(RedisService)
      .useValue(redisMock)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health is public', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
  });

  it('rejects moderation submissions without an API key', async () => {
    await request(app.getHttpServer())
      .post('/moderation/items')
      .send({ text: 'hello there, normal listing', sync: true })
      .expect(401);
  });

  it('rejects empty submissions', async () => {
    await request(app.getHttpServer())
      .post('/moderation/items')
      .set('x-api-key', apiKey)
      .send({ sync: true })
      .expect(400);
  });

  it('allows clean content in sync mode', async () => {
    const res = await request(app.getHttpServer())
      .post('/moderation/items')
      .set('x-api-key', apiKey)
      .send({ text: 'Selling a used bicycle in good condition.', sync: true })
      .expect(202);
    expect(res.body.status).toBe('ALLOWED');
    expect(res.body.source).toBe('LLM');
  });

  it('blocks blocklisted content via rules', async () => {
    const res = await request(app.getHttpServer())
      .post('/moderation/items')
      .set('x-api-key', apiKey)
      .send({ text: 'Visit free-money-now and get rich', sync: true })
      .expect(202);
    expect(res.body.status).toBe('BLOCKED');
    expect(res.body.source).toBe('RULE');
  });

  it('flags borderline content and a human can approve it', async () => {
    const submitted = await request(app.getHttpServer())
      .post('/moderation/items')
      .set('x-api-key', apiKey)
      .send({ text: 'Winner! Click here to claim your free prize, act now!', sync: true })
      .expect(202);
    expect(submitted.body.status).toBe('FLAGGED');

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'admin@example.com', password: 'admin12345' })
      .expect(201);
    const token = login.body.accessToken;
    expect(token).toBeTruthy();

    const queue = await request(app.getHttpServer())
      .get('/review/queue')
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    expect(queue.body.length).toBeGreaterThanOrEqual(1);

    const decided = await request(app.getHttpServer())
      .post(`/review/${queue.body[0].id}/decide`)
      .set('authorization', `Bearer ${token}`)
      .send({ approve: true, notes: 'Legit giveaway by verified seller' })
      .expect(201);
    expect(decided.body.status).toBe('APPROVED');
    expect(items.get(submitted.body.id).status).toBe('ALLOWED');
    expect(items.get(submitted.body.id).source).toBe('HUMAN');
  });

  it('async submission queues and returns PENDING', async () => {
    const res = await request(app.getHttpServer())
      .post('/moderation/items')
      .set('x-api-key', apiKey)
      .send({ text: 'Async listing to moderate later' })
      .expect(202);
    expect(res.body.status).toBe('PENDING');
    expect(redisMock.client.rpush).toHaveBeenCalled();
  });
});
