import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { LinkedInOAuthClient } from './linkedin-oauth.client.js';
import { createState, LINKEDIN_STATE_TTL_MS, readState } from './linkedin-state.js';

/**
 * Covers the OAuth half of the LinkedIn integration over real HTTP against a
 * local stub: the consent URL, the code exchange, the refresh grant and the
 * member lookup. No test touches LinkedIn or needs a real app.
 */
describe('LinkedIn OAuth', () => {
  const SECRET = 'test-jwt-secret-for-state';
  const CLIENT_ID = 'test-client-id';
  const CLIENT_SECRET = 'test-client-secret';
  const REDIRECT = 'https://api.example.com/platform-accounts/linkedin/callback';

  describe('state', () => {
    it('reads back the user it was signed for', () => {
      const token = createState('user-1', SECRET);
      expect(readState(token, SECRET)).toMatchObject({ userId: 'user-1' });
    });

    it('refuses a state signed with another secret', () => {
      const token = createState('user-1', 'another-secret');
      expect(readState(token, SECRET)).toBeNull();
    });

    it('refuses a state whose body was edited', () => {
      const [body, signature] = createState('user-1', SECRET).split('.');
      const forged = Buffer.from(
        JSON.stringify({ userId: 'someone-else', expiresAt: Date.now() + 60000, nonce: 'x' }),
        'utf8',
      ).toString('base64url');
      expect(body).toBeDefined();
      expect(readState(`${forged}.${signature}`, SECRET)).toBeNull();
    });

    it('refuses an expired state', () => {
      const issued = Date.now();
      const token = createState('user-1', SECRET, issued);
      expect(readState(token, SECRET, issued + LINKEDIN_STATE_TTL_MS + 1)).toBeNull();
    });

    it('refuses anything that is not a state', () => {
      expect(readState('', SECRET)).toBeNull();
      expect(readState('not-a-state', SECRET)).toBeNull();
      expect(readState('a.b.c', SECRET)).toBeNull();
    });
  });

  describe('client', () => {
    let server: Server;
    let oauthUrl: string;
    let tokenReply: (res: import('node:http').ServerResponse) => void;
    let profileReply: (res: import('node:http').ServerResponse) => void;
    let tokenBodies: URLSearchParams[];

    const json = (res: import('node:http').ServerResponse, status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    const client = (extra: Record<string, unknown> = {}): LinkedInOAuthClient =>
      new LinkedInOAuthClient({
        get: (key: string) =>
          ({
            LINKEDIN_CLIENT_ID: CLIENT_ID,
            LINKEDIN_CLIENT_SECRET: CLIENT_SECRET,
            LINKEDIN_REDIRECT_URI: REDIRECT,
            LINKEDIN_OAUTH_BASE_URL: oauthUrl,
            LINKEDIN_API_BASE_URL: oauthUrl,
            PUBLISH_TIMEOUT_MS: 1000,
            ...extra,
          })[key],
      } as unknown as ConfigService);

    beforeAll(async () => {
      server = createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => (raw += chunk));
        req.on('end', () => {
          if (req.url === '/oauth/v2/accessToken') {
            tokenBodies.push(new URLSearchParams(raw));
            tokenReply(res);
            return;
          }
          profileReply(res);
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      oauthUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(() => {
      tokenBodies = [];
      tokenReply = (res) =>
        json(res, 200, {
          access_token: 'member-token',
          expires_in: 5184000,
          refresh_token: 'refresh-token',
          scope: 'w_member_social',
        });
      profileReply = (res) => json(res, 200, { sub: 'abc123', name: 'Ibrahim A' });
    });

    it('reports which variables are still missing', () => {
      expect(client().missingConfiguration()).toEqual([]);
      expect(client({ LINKEDIN_CLIENT_SECRET: undefined }).missingConfiguration()).toEqual([
        'LINKEDIN_CLIENT_SECRET',
      ]);
      expect(
        client({
          LINKEDIN_CLIENT_ID: undefined,
          LINKEDIN_REDIRECT_URI: undefined,
        }).missingConfiguration(),
      ).toEqual(['LINKEDIN_CLIENT_ID', 'LINKEDIN_REDIRECT_URI']);
    });

    it('builds the consent URL LinkedIn expects', () => {
      const url = new URL(client().authorizeUrl('signed-state'));
      expect(`${url.origin}${url.pathname}`).toBe(`${oauthUrl}/oauth/v2/authorization`);
      expect(url.searchParams.get('response_type')).toBe('code');
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
      expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
      expect(url.searchParams.get('state')).toBe('signed-state');
      expect(url.searchParams.get('scope')).toBe('w_member_social');
    });

    it('exchanges the code for a member token with an expiry', async () => {
      const before = Date.now();
      const tokens = await client().exchangeCode('the-code');
      expect(tokenBodies[0].get('grant_type')).toBe('authorization_code');
      expect(tokenBodies[0].get('code')).toBe('the-code');
      expect(tokenBodies[0].get('redirect_uri')).toBe(REDIRECT);
      expect(tokenBodies[0].get('client_secret')).toBe(CLIENT_SECRET);
      expect(tokens.accessToken).toBe('member-token');
      expect(tokens.refreshToken).toBe('refresh-token');
      expect(tokens.expiresAt).toBeGreaterThan(before + 5000000 * 1000);
    });

    it('renews with the refresh token', async () => {
      tokenReply = (res) => json(res, 200, { access_token: 'renewed-token', expires_in: 100 });
      const tokens = await client().refresh('refresh-token');
      expect(tokenBodies[0].get('grant_type')).toBe('refresh_token');
      expect(tokenBodies[0].get('refresh_token')).toBe('refresh-token');
      expect(tokens.accessToken).toBe('renewed-token');
    });

    it('turns a rejected exchange into one readable message without the secret', async () => {
      tokenReply = (res) =>
        json(res, 400, { error: 'invalid_redirect_uri', error_description: 'Redirect mismatch' });
      await expect(client().exchangeCode('bad')).rejects.toThrow(BadRequestException);
      await expect(client().exchangeCode('bad')).rejects.toThrow(/Redirect mismatch/);
      const message = await client()
        .exchangeCode('bad')
        .catch((error: Error) => error.message);
      expect(message).not.toContain(CLIENT_SECRET);
    });

    it('resolves the member from the token', async () => {
      expect(await client().fetchMember('member-token')).toEqual({
        authorUrn: 'urn:li:person:abc123',
        name: 'Ibrahim A',
      });
    });

    it('falls back to the classic profile endpoint', async () => {
      profileReply = (res) => {
        if (res.req.url === '/v2/userinfo') {
          json(res, 403, { message: 'Not enough permissions' });
          return;
        }
        json(res, 200, { id: 'xyz789', localizedFirstName: 'Ibrahim', localizedLastName: 'A' });
      };
      expect(await client().fetchMember('member-token')).toEqual({
        authorUrn: 'urn:li:person:xyz789',
        name: 'Ibrahim A',
      });
    });

    it('connects without a member when the app has no profile scope', async () => {
      profileReply = (res) => json(res, 403, { message: 'Not enough permissions' });
      expect(await client().fetchMember('member-token')).toEqual({});
    });
  });
});
