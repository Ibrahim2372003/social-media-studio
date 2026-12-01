import { validateEnv } from './env.validation.js';

describe('validateEnv', () => {
  it('applies defaults when variables are missing', () => {
    const env = validateEnv({});
    expect(env.NODE_ENV).toBe('development');
    expect(env.API_PORT).toBe(3000);
  });

  it('converts a numeric string port', () => {
    expect(validateEnv({ API_PORT: '4100' }).API_PORT).toBe(4100);
  });

  it('rejects an invalid port', () => {
    expect(() => validateEnv({ API_PORT: '70000' })).toThrow(/API_PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => validateEnv({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('defaults the JWT settings outside production', () => {
    const env = validateEnv({});
    expect(env.JWT_ACCESS_SECRET).toBeTruthy();
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe(900);
    expect(env.REFRESH_TOKEN_TTL_DAYS).toBe(30);
  });

  it('requires a real JWT secret in production', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(
      validateEnv({ NODE_ENV: 'production', JWT_ACCESS_SECRET: 'a-strong-secret' })
        .JWT_ACCESS_SECRET,
    ).toBe('a-strong-secret');
  });

  it('converts numeric string lifetimes', () => {
    const env = validateEnv({ JWT_ACCESS_TTL_SECONDS: '1800', REFRESH_TOKEN_TTL_DAYS: '7' });
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe(1800);
    expect(env.REFRESH_TOKEN_TTL_DAYS).toBe(7);
  });
});
