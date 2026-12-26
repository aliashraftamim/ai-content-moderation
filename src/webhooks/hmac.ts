import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Webhook signing: `x-mod-signature: t=<unix>,v1=<hex hmac-sha256>` over
 * `${t}.${rawBody}` with the tenant's webhook secret (Stripe-style), so
 * receivers can verify authenticity and reject replays by timestamp.
 */
export function signPayload(secret: string, rawBody: string, timestampSec: number): string {
  const mac = createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex');
  return `t=${timestampSec},v1=${mac}`;
}

export function verifyPayload(
  secret: string,
  rawBody: string,
  header: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  const parts = Object.fromEntries(
    header.split(',').map((p) => {
      const [k, v] = p.split('=');
      return [k?.trim(), v?.trim()];
    }),
  );
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  const given = parts.v1 ?? '';
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
