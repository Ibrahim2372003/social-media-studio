/**
 * Loaded by Jest before any test file, so the environment the API boots with is
 * the test one. The shared-account quota is a deployment policy: the e2e suites
 * publish many times as one user on purpose, and would hit the cap.
 */
process.env.SHARED_PUBLISH_DAILY_CAP = '0';
