-- AlterTable
ALTER TABLE "Delivery" ADD COLUMN "leaseExpiresAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Delivery_state_nextRetryAt_idx" ON "Delivery"("state", "nextRetryAt");

-- CreateIndex
CREATE INDEX "Delivery_state_leaseExpiresAt_idx" ON "Delivery"("state", "leaseExpiresAt");

-- Scheduled posts are found by status and time.
CREATE INDEX "Post_status_scheduledAt_idx" ON "Post"("status", "scheduledAt");
