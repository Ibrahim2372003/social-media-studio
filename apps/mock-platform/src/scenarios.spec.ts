import { parseScenarioHeaders } from './scenarios.js';

describe('parseScenarioHeaders', () => {
  it('defaults to success with default delays', () => {
    const parsed = parseScenarioHeaders({});
    expect(parsed).toEqual({
      scenario: 'success',
      delayMs: 2500,
      retryAfterSeconds: 30,
      webhookDelayMs: 1000,
    });
  });

  it('parses a scenario and numeric overrides', () => {
    const parsed = parseScenarioHeaders({
      'x-mock-scenario': 'rate-limit',
      'x-mock-retry-after-seconds': '5',
      'x-mock-delay-ms': '10',
      'x-mock-webhook-delay-ms': '0',
    });
    expect(parsed).toEqual({
      scenario: 'rate-limit',
      delayMs: 10,
      retryAfterSeconds: 5,
      webhookDelayMs: 0,
    });
  });

  it('rejects unknown scenarios with an error', () => {
    const parsed = parseScenarioHeaders({ 'x-mock-scenario': 'explode' });
    expect('error' in parsed && parsed.error).toContain('explode');
  });

  it('falls back on invalid numbers and clamps runaway delays', () => {
    const parsed = parseScenarioHeaders({
      'x-mock-scenario': 'delayed',
      'x-mock-delay-ms': 'not-a-number',
      'x-mock-webhook-delay-ms': '999999999',
    });
    expect(parsed).toMatchObject({ delayMs: 2500, webhookDelayMs: 60_000 });
  });
});
