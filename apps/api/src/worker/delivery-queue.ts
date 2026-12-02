/**
 * What the worker needs from a job queue. PostgreSQL stays the source of
 * truth; a job only says "look at this delivery at this time", so losing the
 * queue loses nothing the next sweep cannot rebuild.
 */
export abstract class DeliveryQueue {
  /**
   * Ask for the delivery to be processed after `delayMs`. Asking again with
   * the same `jobId` while the job still exists must be a no-op.
   */
  abstract enqueue(deliveryId: string, jobId: string, delayMs: number): Promise<void>;
  abstract close(): Promise<void>;
}
