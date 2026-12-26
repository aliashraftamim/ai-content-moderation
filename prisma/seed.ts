import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash } from 'crypto';

const prisma = new PrismaClient();

/**
 * Dummy seed data for local demo only.
 * Admin:  admin@example.com / admin12345
 * Tenant API key (demo): mod_demo_key_1234567890
 */
async function main() {
  const admin = await prisma.adminUser.upsert({
    where: { email: 'admin@example.com' },
    update: {},
    create: {
      email: 'admin@example.com',
      passwordHash: await bcrypt.hash('admin12345', 10),
      role: 'ADMIN',
    },
  });
  await prisma.adminUser.upsert({
    where: { email: 'reviewer@example.com' },
    update: {},
    create: {
      email: 'reviewer@example.com',
      passwordHash: await bcrypt.hash('reviewer12345', 10),
      role: 'REVIEWER',
    },
  });

  const demoKey = 'mod_demo_key_1234567890';
  const tenant = await prisma.tenant.upsert({
    where: { apiKeyHash: createHash('sha256').update(demoKey).digest('hex') },
    update: {},
    create: {
      name: 'Demo Marketplace',
      apiKeyHash: createHash('sha256').update(demoKey).digest('hex'),
      apiKeyPrefix: demoKey.slice(0, 12),
      webhookUrl: 'https://example.com/hooks/moderation',
      webhookSecret: 'whsec_demo_dummy_secret',
    },
  });

  await prisma.policy.upsert({
    where: { tenantId: tenant.id },
    update: {},
    create: {
      tenantId: tenant.id,
      flagThreshold: 0.5,
      blockThreshold: 0.85,
      categories: ['spam', 'harassment', 'hate', 'sexual', 'violence', 'scam'],
      blocklist: ['free-money-now', 'crypto-doubler'],
      failMode: 'REVIEW',
    },
  });

  const samples = [
    { text: 'Selling a used bicycle, good condition, pickup in the city centre.', status: 'ALLOWED' as const },
    { text: 'WINNER!! Claim your prize, send gift cards to unlock your reward now!!!', status: 'FLAGGED' as const },
    { text: 'Visit free-money-now and double your crypto-doubler deposit today', status: 'BLOCKED' as const },
  ];
  for (const [i, s] of samples.entries()) {
    const item = await prisma.moderationItem.create({
      data: {
        tenantId: tenant.id,
        externalId: `demo-listing-${i + 1}`,
        contentType: 'TEXT',
        text: s.text,
        status: s.status,
        decision: s.status,
        source: s.status === 'BLOCKED' ? 'RULE' : 'LLM',
        confidence: s.status === 'ALLOWED' ? 0.04 : s.status === 'FLAGGED' ? 0.62 : 0.99,
        categories: s.status === 'ALLOWED' ? [] : ['spam', 'scam'],
        reasons: s.status === 'ALLOWED' ? [] : ['seed sample'],
        decidedAt: new Date(),
      },
    });
    await prisma.decisionAudit.create({
      data: {
        itemId: item.id,
        stage: 'seed',
        outcome: s.status,
        model: 'mock-lexicon-v1',
        latencyMs: 3,
        costEstimateUsd: 0,
      },
    });
    if (s.status === 'FLAGGED') {
      await prisma.reviewTask.create({ data: { itemId: item.id } });
    }
  }

  console.log(`Seeded admin ${admin.email}, tenant "${tenant.name}" (demo API key: ${demoKey})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
