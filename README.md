# AI Content Moderation Service

[![CI](https://github.com/aliashraftamim/ai-content-moderation/actions/workflows/ci.yml/badge.svg)](https://github.com/aliashraftamim/ai-content-moderation/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?style=flat-square&logo=redis&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)

A production-style **AI content moderation service**: client products submit
text and/or image URLs, cheap deterministic **rule checks** run first, an
**LLM verdict** follows, per-tenant **confidence thresholds** decide
allow / flag / block, and borderline content lands in a **human review
queue**. Every decision is audit-logged and pushed back to the client as an
HMAC-signed webhook. Built the way I build client backends that run in
production, as a clean-room showcase.

**Runs with zero API keys**: the default LLM provider is a deterministic
mock, so the full pipeline works locally and in CI. Set
`LLM_PROVIDER=openai` + `OPENAI_API_KEY` for real model verdicts.

## Features

- **Multi-tenant API keys** — `x-api-key` auth, only the SHA-256 hash is
  stored, tenant lookups cached in Redis, per-tenant rate limiting
- **Rule engine (stage 1)** — tenant blocklist (hard block), link spam,
  contact-info leakage, scam phrases, shouting, repetition, length and
  image-URL checks; hard hits block immediately and **skip the LLM**
- **LLM verdict (stage 2)** — provider interface with an OpenAI adapter
  (JSON verdict, timeout, cost estimate) and a deterministic mock provider
  for tests/demo; rule hits are passed to the model as context
- **Threshold decisions** — per-tenant flag/block thresholds and enabled
  categories; rule risk can raise but never lower the effective confidence
- **Fallback policy** — when the LLM is down, each tenant picks `REVIEW`
  (flag for a human, the default), `FAIL_OPEN` or `FAIL_CLOSED`; a strong
  rule signal blocks regardless
- **Async pipeline** — Redis-backed queue (ready list + delayed sorted set +
  dead-letter list), retries with exponential backoff, at-least-once
  delivery with idempotent handlers; `sync: true` decides inline instead
- **Human review queue** — flagged items wait for approve/reject with
  reviewer notes; the override re-notifies the tenant
- **Signed webhooks** — Stripe-style `t=…,v1=…` HMAC-SHA256 signatures,
  replay window, delivery attempts recorded, retries with backoff
- **Audit log** — one row per pipeline stage: rule hits, model, latency,
  cost estimate, fallback reason; stats endpoint aggregates all of it
- **Platform** — admin/reviewer JWT auth with roles, global validation,
  structured errors, request logging, health check, Swagger/OpenAPI,
  Docker + CI

## Architecture

```mermaid
flowchart LR
  Client[Client product] -->|POST /moderation/items<br/>x-api-key| API[NestJS API]
  API --> PG[(PostgreSQL<br/>Prisma)]
  API -->|enqueue| Q[(Redis queue<br/>ready / delayed / dead)]
  Q --> Worker[Pipeline worker]
  Worker --> Rules[1. Rule engine]
  Rules -->|hard hit: block, no LLM call| PG
  Rules --> LLM[2. LLM provider<br/>mock or OpenAI]
  LLM --> Decide[3. Threshold decision]
  Decide --> PG
  Decide -->|FLAGGED| Review[Human review queue]
  Reviewer[Reviewer / admin] -->|JWT| API
  Decide -->|HMAC-signed webhook| Client
  API --> Redis[(Redis<br/>cache + rate limit)]
```

## Pipeline sequence

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant Q as Redis queue
  participant P as Pipeline
  participant L as LLM
  participant R as Reviewer
  C->>A: POST /moderation/items (text / imageUrl)
  A-->>C: 202 { id, status: PENDING }
  A->>Q: enqueue moderate job
  Q->>P: process item
  P->>P: rule checks (blocklist, spam, contact info…)
  alt hard rule hit
    P->>P: BLOCKED (source=RULE), LLM skipped
  else
    P->>L: classify(text, image, categories, rule hits)
    alt LLM ok
      L-->>P: confidence + categories + reasons
      P->>P: thresholds -> ALLOWED / FLAGGED / BLOCKED
    else LLM down / timeout
      P->>P: tenant failMode -> REVIEW / FAIL_OPEN / FAIL_CLOSED
    end
  end
  opt FLAGGED
    P->>R: review task opened
    R->>A: approve / reject + notes
  end
  P-->>C: webhook moderation.decided (HMAC-signed, retried)
```

## Data model

```mermaid
erDiagram
  TENANT ||--|| POLICY : configures
  TENANT ||--o{ MODERATION_ITEM : submits
  MODERATION_ITEM ||--o{ DECISION_AUDIT : "explained by"
  MODERATION_ITEM ||--o| REVIEW_TASK : "reviewed in"
  MODERATION_ITEM ||--o{ WEBHOOK_DELIVERY : "notified via"
  ADMIN_USER ||--o{ REVIEW_TASK : decides
  TENANT {
    uuid id PK
    string name
    string apiKeyHash UK
    string webhookUrl
    string webhookSecret
  }
  POLICY {
    uuid id PK
    float flagThreshold
    float blockThreshold
    json categories
    json blocklist
    enum failMode
  }
  MODERATION_ITEM {
    uuid id PK
    string externalId
    enum contentType
    string text
    string imageUrl
    enum status
    float confidence
    json categories
    enum source
  }
  DECISION_AUDIT {
    uuid id PK
    string stage
    string outcome
    json ruleHits
    string model
    int latencyMs
    float costEstimateUsd
  }
  REVIEW_TASK {
    uuid id PK
    enum status
    string notes
  }
  WEBHOOK_DELIVERY {
    uuid id PK
    string url
    enum status
    int attempts
  }
```

## API overview

Client endpoints authenticate with the `x-api-key` header; admin endpoints
with a Bearer JWT from `POST /auth/login`. Full docs at `/docs` (Swagger).

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/moderation/items` | API key | Submit text and/or image URL. Async by default (202 + webhook); `sync: true` returns the verdict inline |
| GET | `/moderation/items` | API key | List own items, filter by `status` |
| GET | `/moderation/items/:id` | API key | Item with audit trail and review task |
| POST | `/auth/login` | — | Admin/reviewer login |
| POST | `/tenants` | Admin | Create tenant; API key + webhook secret returned once |
| GET | `/tenants` | Admin | List tenants and policies |
| GET/PATCH | `/tenants/:id/policy` | Admin | Read/update thresholds, categories, blocklist, fail mode |
| GET | `/review/queue` | JWT | Open human review tasks, oldest first |
| POST | `/review/:id/decide` | JWT | Approve/reject with notes |
| GET | `/stats` | JWT | Counts by status/source, open reviews, LLM calls/cost/latency, queue depths |
| GET | `/health` | — | DB + Redis health |

### Submit example

```bash
curl -X POST http://localhost:3000/moderation/items \
  -H 'x-api-key: mod_demo_key_1234567890' \
  -H 'content-type: application/json' \
  -d '{"externalId":"listing-42","text":"Winner! Send gift cards to unlock your reward","sync":true}'
```

```json
{
  "id": "…",
  "status": "FLAGGED",
  "confidence": 0.72,
  "categories": ["spam", "scam"],
  "reasons": ["spam: matched \"winner\"", "scam: matched \"gift card\""],
  "source": "LLM"
}
```

### Webhook verification (receiver side)

Deliveries carry `x-mod-signature: t=<unix>,v1=<hex>` where `v1` is
HMAC-SHA256 of `` `${t}.${rawBody}` `` with the tenant webhook secret.
Reject timestamps older than 5 minutes to prevent replays.

## Quickstart

```bash
docker compose up -d          # app + Postgres + Redis
npx prisma db seed            # dummy admin + demo tenant (or run seed in the app container)
curl http://localhost:3000/health
```

Without Docker: copy `.env.example` to `.env`, point `DATABASE_URL` /
`REDIS_URL` at your instances, then `npm ci && npx prisma migrate deploy &&
npm run db:seed && npm run start:dev`.

Seed accounts (dummy, local only): admin `admin@example.com` /
`admin12345`, reviewer `reviewer@example.com` / `reviewer12345`, demo
tenant API key `mod_demo_key_1234567890`.

## Design decisions

- **Rules before LLM (cost control).** A blocklist hit or obvious spam
  pattern is decided for free; the model is only paid for content that
  actually needs judgement. Rule hits are still passed to the LLM as
  context, and the audit log records which stage decided, so cost per
  decision is visible in `/stats`.
- **Fail to a human, not to allow.** Moderation that silently allows
  content when the model times out is a liability; the default `REVIEW`
  fail mode flags instead. Tenants that prefer availability over safety can
  choose `FAIL_OPEN` explicitly, per policy — the choice is recorded in
  the audit log either way.
- **Thresholds are tenant policy, not code.** A marketplace and a kids'
  community need different flag/block lines and different categories;
  both are data (`Policy`), changeable without a deploy.
- **At-least-once queue, idempotent handlers.** The Redis queue may
  redeliver; the pipeline re-checks item status before deciding and
  webhook delivery re-checks delivery status, so duplicates are harmless.
  `QUEUE_WORKER_ENABLED=false` lets API and worker scale separately.
- **Mock provider as a first-class citizen.** The deterministic lexicon
  provider makes CI, demos and local dev work with zero keys and exact
  assertions; the OpenAI adapter sits behind the same interface. The mock
  is a stand-in, not a production classifier — that boundary is explicit.
- **Latency budget.** Sync mode exists for publish-time checks, but async
  + webhook is the default so a slow model never blocks a client's write
  path; the LLM call itself has a hard timeout (`LLM_TIMEOUT_MS`).

## Testing

```bash
npm test          # unit: rule engine, thresholds, fallback, pipeline
                  # (LLM-skip, review task, idempotency), HMAC, backoff, mock LLM
npm run test:e2e  # HTTP surface with mocked Postgres/Redis + mock LLM
npm run lint && npm run typecheck && npm run build
```

CI runs the same suite plus `prisma migrate deploy` against real
PostgreSQL 16 and Redis 7 services.

## Project structure

```
src/
  moderation/   submit / list / get items (API-key auth)
  pipeline/     rule engine, decision logic, LLM providers, orchestrator
  queue/        Redis job queue with retries, backoff, dead-letter
  review/       human review queue
  webhooks/     HMAC signing + signed delivery with retries
  tenants/      tenant + policy administration
  auth/         admin/reviewer JWT login
  stats/ health/ common/ prisma/ redis/
prisma/         schema, migration, dummy seed
test/           e2e suite (mocked DB/Redis/LLM)
```

## Roadmap

- Image moderation via vision model scoring per category (adapter ready)
- Per-tenant usage quotas and billing counters
- Appeal flow: client disputes a block, reviewer re-decides with history
- Queue metrics export (Prometheus) and dead-letter replay endpoint
- Batch submission endpoint for backfill moderation

## License

MIT
