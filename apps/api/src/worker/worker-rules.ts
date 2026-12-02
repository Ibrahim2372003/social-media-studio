/** Name of the BullMQ queue that carries delivery jobs. */
export const DELIVERY_QUEUE_NAME = 'delivery-jobs';

/** Injection token for the DeliveryQueue. */
export const DELIVERY_QUEUE = 'DELIVERY_QUEUE';

/**
 * Job ids are deterministic so asking for the same work twice is a no-op
 * while the job is still queued: one id per delivery, attempt count and due
 * time. BullMQ forbids ':' in custom ids, hence the dashes.
 */
export function jobIdFor(deliveryId: string, attemptsSoFar: number, dueAt: Date | null): string {
  return `delivery-${deliveryId}-${attemptsSoFar}-${dueAt ? dueAt.getTime() : 0}`;
}

/** Milliseconds to wait before a job should run; never negative. */
export function delayUntil(dueAt: Date | null, now: Date): number {
  if (!dueAt) return 0;
  return Math.max(0, dueAt.getTime() - now.getTime());
}

/** The worker's error text for an attempt that never finished. */
export const CRASH_RECOVERY_MESSAGE =
  'The worker stopped during this attempt. Retrying with the same platform idempotency key, so the platform deduplicates if the post was stored.';
