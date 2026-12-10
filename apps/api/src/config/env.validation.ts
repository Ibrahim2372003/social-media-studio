import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min, validateSync } from 'class-validator';

/** Only used when NODE_ENV is not production; production must set its own. */
const DEV_JWT_SECRET = 'studio-dev-only-jwt-secret-change-me';

export class EnvironmentVariables {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @IsInt()
  @Min(1)
  @Max(65535)
  API_PORT: number = 3000;

  @IsOptional()
  @IsIn(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  LOG_LEVEL?: string;

  /** PostgreSQL connection string used by Prisma. */
  @IsOptional()
  @IsString()
  DATABASE_URL?: string;

  /**
   * Browser origins allowed to call the API, comma-separated. Unset means
   * same-origin only (local development proxies through Vite). A deployment
   * sets it to the dashboard's origin, for example
   * `https://social-media-studio-oclt.onrender.com`.
   */
  @IsOptional()
  @IsString()
  CORS_ORIGIN?: string;

  @IsString()
  JWT_ACCESS_SECRET: string = DEV_JWT_SECRET;

  /** Access token lifetime in seconds. */
  @IsInt()
  @Min(60)
  @Max(86400)
  JWT_ACCESS_TTL_SECONDS: number = 900;

  /** Refresh token lifetime in days. */
  @IsInt()
  @Min(1)
  @Max(365)
  REFRESH_TOKEN_TTL_DAYS: number = 30;

  /** Base URL of the mock platform (Phase 5). Local-development default. */
  @IsOptional()
  @IsString()
  MOCK_PLATFORM_BASE_URL?: string;

  /** Bearer token for the mock platform. Local-development default. */
  @IsOptional()
  @IsString()
  MOCK_PLATFORM_TOKEN?: string;

  /**
   * Telegram bot token from @BotFather (Phase 7). Secret: set it in the
   * environment of the API and worker only, never in the repository.
   */
  @IsOptional()
  @IsString()
  TELEGRAM_BOT_TOKEN?: string;

  /** Target chat: a numeric chat id or a public channel handle such as @my_channel. */
  @IsOptional()
  @IsString()
  TELEGRAM_CHAT_ID?: string;

  /** Telegram Bot API base URL. Only tests and local stubs change the default. */
  @IsOptional()
  @IsString()
  TELEGRAM_API_BASE_URL?: string;

  /**
   * Key material for encrypting per-user platform credentials. Unset means the
   * key is derived from JWT_ACCESS_SECRET, so rotating that secret makes users
   * reconnect their accounts (docs/credentials.md).
   */
  @IsOptional()
  @IsString()
  CREDENTIAL_ENCRYPTION_KEY?: string;

  /**
   * How many posts one account may publish through a shared project account in
   * 24 hours. 0 turns the cap off.
   */
  @IsInt()
  @Min(0)
  @Max(1000)
  SHARED_PUBLISH_DAILY_CAP: number = 5;

  /**
   * Accounts that never count against the shared-account cap, comma-separated
   * (the owner's own login). Everyone else is capped.
   */
  @IsOptional()
  @IsString()
  SHARED_PUBLISH_EXEMPT_EMAILS?: string;

  /**
   * Text appended to posts that go out through a shared project account, so
   * readers can tell them apart. Empty keeps them clean.
   */
  @IsOptional()
  @IsString()
  SHARED_PUBLISH_FOOTER?: string = 'posted via the Social Media Studio demo';

  /**
   * LinkedIn member access token with `w_member_social` (Phase 10). Secret:
   * set it in the environment of the API and worker only, never in the
   * repository. Tokens expire after about 60 days; see docs/linkedin.md.
   */
  @IsOptional()
  @IsString()
  LINKEDIN_ACCESS_TOKEN?: string;

  /**
   * Person URN of the member who posts, for example `urn:li:person:abc123`.
   * Optional: without it the adapter asks `/v2/userinfo` (then `/v2/me`).
   */
  @IsOptional()
  @IsString()
  LINKEDIN_AUTHOR_URN?: string;

  /** Default visibility for LinkedIn posts: PUBLIC or CONNECTIONS. */
  @IsOptional()
  @IsIn(['PUBLIC', 'CONNECTIONS'])
  LINKEDIN_VISIBILITY?: string;

  /** LinkedIn API base URL. Only tests and local stubs change the default. */
  @IsOptional()
  @IsString()
  LINKEDIN_API_BASE_URL?: string;

  /**
   * Client id of the LinkedIn developer app (Phase 10, per-user connections).
   * Not a secret: it appears in the consent URL.
   */
  @IsOptional()
  @IsString()
  LINKEDIN_CLIENT_ID?: string;

  /**
   * Client secret of that app. Secret: set it in the host's environment only,
   * never in the repository, a chat or a log (docs/linkedin.md).
   */
  @IsOptional()
  @IsString()
  LINKEDIN_CLIENT_SECRET?: string;

  /**
   * The redirect URL registered on the app, for example
   * `https://<api host>/platform-accounts/linkedin/callback`. LinkedIn compares
   * it exactly, so it is configuration and never derived from the request.
   */
  @IsOptional()
  @IsString()
  LINKEDIN_REDIRECT_URI?: string;

  /** Scopes asked for when a user connects. `w_member_social` posts for them. */
  @IsOptional()
  @IsString()
  LINKEDIN_OAUTH_SCOPES?: string;

  /** LinkedIn OAuth host. Only tests and local stubs change the default. */
  @IsOptional()
  @IsString()
  LINKEDIN_OAUTH_BASE_URL?: string;

  /**
   * Dashboard origin the browser returns to after the LinkedIn callback.
   * Unset falls back to the first CORS origin.
   */
  @IsOptional()
  @IsString()
  WEB_APP_URL?: string;

  /** Writing provider for AI suggestions. Only the offline mock exists for now. */
  @IsIn(['mock'])
  AI_PROVIDER = 'mock' as const;

  /** How long one AI call may take, in milliseconds. */
  @IsInt()
  @Min(1000)
  @Max(120000)
  AI_TIMEOUT_MS: number = 15000;

  /** Longest post the AI assistant accepts, in characters. */
  @IsInt()
  @Min(100)
  @Max(63206)
  AI_MAX_INPUT_CHARS: number = 10000;

  /** Timeout for one publish call to a platform, in milliseconds. */
  @IsInt()
  @Min(100)
  @Max(60000)
  PUBLISH_TIMEOUT_MS: number = 5000;

  /** Maximum publication attempts per delivery before it is marked FAILED. */
  @IsInt()
  @Min(1)
  @Max(10)
  PUBLISH_MAX_ATTEMPTS: number = 5;

  /** Retention of API idempotency keys, in hours. */
  @IsInt()
  @Min(1)
  @Max(168)
  IDEMPOTENCY_TTL_HOURS: number = 24;

  /** Redis connection string for the job queue. Required by the worker only. */
  @IsOptional()
  @IsString()
  REDIS_URL?: string;

  /** Jobs the worker runs in parallel. */
  @IsInt()
  @Min(1)
  @Max(50)
  WORKER_CONCURRENCY: number = 5;

  /** How often the worker sweeps PostgreSQL for due, stuck and scheduled work. */
  @IsInt()
  @Min(1000)
  @Max(300000)
  WORKER_SWEEP_INTERVAL_MS: number = 15000;

  /** How long an attempt may run before the worker treats it as crashed. */
  @IsInt()
  @Min(30)
  @Max(3600)
  WORKER_LEASE_SECONDS: number = 120;

  /**
   * Publishes due scheduled posts and delayed retries inside the API process,
   * with no worker and no Redis. Set to '1' on hosts that cannot run a second
   * process (Render's free plan); leave unset everywhere else. See
   * docs/worker.md.
   */
  @IsOptional()
  @IsIn(['0', '1'])
  INLINE_SCHEDULER?: string;

  /** How often the inline scheduler looks for due work, in milliseconds. */
  @IsInt()
  @Min(15000)
  @Max(900000)
  INLINE_SCHEDULER_INTERVAL_MS: number = 60000;
}

/**
 * Validates configuration at startup so a bad environment fails fast.
 * Database, queue and integration settings join this list with their phases.
 */
/**
 * Splits `CORS_ORIGIN` into the list `enableCors` takes. Blank entries are
 * dropped, so an unset or empty value means "no cross-origin browser access".
 */
export function parseCorsOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
}

export function validateEnv(config: Record<string, unknown>): EnvironmentVariables {
  // Hosting platforms (Render, Heroku, Fly) inject the port to listen on as
  // PORT. Honour it when the app's own API_PORT is not set.
  const withPort =
    config.API_PORT === undefined && config.PORT !== undefined
      ? { ...config, API_PORT: config.PORT }
      : config;
  const validated = plainToInstance(EnvironmentVariables, withPort, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });
  if (
    validated.NODE_ENV === 'production' &&
    (!config.JWT_ACCESS_SECRET || validated.JWT_ACCESS_SECRET === DEV_JWT_SECRET)
  ) {
    errors.push({
      property: 'JWT_ACCESS_SECRET',
      constraints: { isString: 'must be set to a strong secret in production' },
      children: [],
      target: validated,
      value: undefined,
    });
  }
  if (errors.length > 0) {
    const details = errors.map(
      (e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`,
    );
    throw new Error(`Invalid environment configuration: ${details.join('; ')}`);
  }
  return validated;
}
