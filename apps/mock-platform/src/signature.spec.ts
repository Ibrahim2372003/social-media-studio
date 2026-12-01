import { buildSignatureHeader, signPayload, verifySignature } from './signature.js';

describe('webhook signatures', () => {
  const secret = 'test-secret';
  const body = '{"event":"post.published"}';

  it('computes HMAC-SHA256 over "<timestamp>.<body>"', () => {
    // Independently computed with: printf '1700000000.{"event":"post.published"}' | openssl dgst -sha256 -hmac test-secret
    expect(signPayload(secret, 1_700_000_000, body)).toBe(
      'b0a7d727575f8f6b0493d671a3538e4aa3273502e08ed0162a2ec5c477728ba3',
    );
  });

  it('round-trips through buildSignatureHeader and verifySignature', () => {
    const header = buildSignatureHeader(secret, body);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifySignature(secret, body, header)).toBe(true);
  });

  it('rejects tampered bodies, wrong secrets, stale timestamps and garbage', () => {
    const header = buildSignatureHeader(secret, body);
    expect(verifySignature(secret, '{"tampered":true}', header)).toBe(false);
    expect(verifySignature('other-secret', body, header)).toBe(false);
    const stale = buildSignatureHeader(secret, body, Date.now() - 10 * 60 * 1000);
    expect(verifySignature(secret, body, stale)).toBe(false);
    expect(verifySignature(secret, body, 'not-a-signature')).toBe(false);
  });
});
