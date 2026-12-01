export interface MockPlatformConfig {
  /** Port the server listens on (MOCK_PLATFORM_PORT, default 4100). */
  port: number;
  /** Bearer token clients must send (MOCK_PLATFORM_TOKEN). */
  authToken: string;
  /** HMAC secret used to sign webhook callbacks (MOCK_WEBHOOK_SECRET). */
  webhookSecret: string;
}

/**
 * Reads configuration from the environment with local-development defaults.
 * The defaults are placeholders for local and test use only, never secrets.
 */
export function getConfig(env: NodeJS.ProcessEnv = process.env): MockPlatformConfig {
  return {
    port: Number.parseInt(env.MOCK_PLATFORM_PORT ?? '4100', 10),
    authToken: env.MOCK_PLATFORM_TOKEN ?? 'dev-mock-token',
    webhookSecret: env.MOCK_WEBHOOK_SECRET ?? 'dev-webhook-secret',
  };
}
