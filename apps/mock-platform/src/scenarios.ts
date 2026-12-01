/**
 * Deterministic failure scenarios, selected per request with headers.
 * Nothing here is random: a given set of headers always produces the same
 * outcome, so tests and the publishing engine can reproduce every scenario.
 */
export const SCENARIOS = [
  'success',
  'rate-limit',
  'temporary-failure',
  'permanent-failure',
  'ambiguous',
  'delayed',
] as const;

export type Scenario = (typeof SCENARIOS)[number];

export interface ScenarioOptions {
  scenario: Scenario;
  /** Response delay for the `delayed` scenario (X-Mock-Delay-Ms). */
  delayMs: number;
  /** Retry-After value for the `rate-limit` scenario (X-Mock-Retry-After-Seconds). */
  retryAfterSeconds: number;
  /** Delay before webhook delivery (X-Mock-Webhook-Delay-Ms). */
  webhookDelayMs: number;
}

export const SCENARIO_HEADER = 'x-mock-scenario';
export const DELAY_HEADER = 'x-mock-delay-ms';
export const RETRY_AFTER_HEADER = 'x-mock-retry-after-seconds';
export const WEBHOOK_DELAY_HEADER = 'x-mock-webhook-delay-ms';

const DEFAULT_DELAY_MS = 2500;
const DEFAULT_RETRY_AFTER_SECONDS = 30;
const DEFAULT_WEBHOOK_DELAY_MS = 1000;
const MAX_DELAY_MS = 60_000;

function parseBoundedInt(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined) {
    return fallback;
  }
  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value) || value < 0) {
    return fallback;
  }
  return Math.min(value, max);
}

/**
 * Parses the scenario headers. Returns an error message when the scenario
 * name is unknown, so the caller can fail the request with a 400 instead of
 * silently running the wrong scenario.
 */
export function parseScenarioHeaders(
  headers: Record<string, string | undefined>,
): ScenarioOptions | { error: string } {
  const rawScenario = headers[SCENARIO_HEADER] ?? 'success';
  if (!(SCENARIOS as readonly string[]).includes(rawScenario)) {
    return {
      error: `Unknown scenario "${rawScenario}". Known scenarios: ${SCENARIOS.join(', ')}.`,
    };
  }
  return {
    scenario: rawScenario as Scenario,
    delayMs: parseBoundedInt(headers[DELAY_HEADER], DEFAULT_DELAY_MS, MAX_DELAY_MS),
    retryAfterSeconds: parseBoundedInt(
      headers[RETRY_AFTER_HEADER],
      DEFAULT_RETRY_AFTER_SECONDS,
      3600,
    ),
    webhookDelayMs: parseBoundedInt(
      headers[WEBHOOK_DELAY_HEADER],
      DEFAULT_WEBHOOK_DELAY_MS,
      MAX_DELAY_MS,
    ),
  };
}
