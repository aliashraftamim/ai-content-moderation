import { signPayload, verifyPayload } from './hmac';

describe('webhook HMAC signing', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ event: 'moderation.decided', itemId: 'x' });
  const now = 1_800_000_000;

  it('round-trips a valid signature', () => {
    const header = signPayload(secret, body, now);
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifyPayload(secret, body, header, 300, now)).toBe(true);
  });

  it('rejects tampered bodies and wrong secrets', () => {
    const header = signPayload(secret, body, now);
    expect(verifyPayload(secret, body + ' ', header, 300, now)).toBe(false);
    expect(verifyPayload('whsec_other', body, header, 300, now)).toBe(false);
  });

  it('rejects stale timestamps (replay protection)', () => {
    const header = signPayload(secret, body, now - 3600);
    expect(verifyPayload(secret, body, header, 300, now)).toBe(false);
  });

  it('rejects malformed headers', () => {
    expect(verifyPayload(secret, body, 'garbage', 300, now)).toBe(false);
    expect(verifyPayload(secret, body, '', 300, now)).toBe(false);
  });
});
