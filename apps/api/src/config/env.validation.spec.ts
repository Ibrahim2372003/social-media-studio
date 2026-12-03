import { parseCorsOrigins, validateEnv } from './env.validation.js';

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

describe('hosting platform port', () => {
  it('uses PORT when API_PORT is not set', () => {
    expect(validateEnv({ PORT: '10000' }).API_PORT).toBe(10000);
  });

  it('prefers an explicit API_PORT over PORT', () => {
    expect(validateEnv({ PORT: '10000', API_PORT: '3000' }).API_PORT).toBe(3000);
  });
});

describe('parseCorsOrigins', () => {
  it('splits a comma-separated list and trims it', () => {
    expect(parseCorsOrigins('https://a.pages.dev, https://b.example')).toEqual([
      'https://a.pages.dev',
      'https://b.example',
    ]);
  });

  it('drops trailing slashes so an origin matches the browser header', () => {
    expect(parseCorsOrigins('https://a.pages.dev/')).toEqual(['https://a.pages.dev']);
  });

  it('returns an empty list when unset or blank', () => {
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins('  ,  ')).toEqual([]);
  });
});
