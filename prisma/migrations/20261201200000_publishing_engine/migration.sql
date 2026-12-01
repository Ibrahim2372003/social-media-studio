-- CreateEnum
CREATE TYPE "DeliveryState" AS ENUM ('PENDING', 'IN_PROGRESS', 'PUBLISHED', 'RETRY_WAITING', 'FAILED', 'RECONCILIATION_REQUIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PublishAttemptOutcome" AS ENUM ('SUCCESS', 'RATE_LIMITED', 'TRANSIENT_ERROR', 'PERMANENT_ERROR', 'AMBIGUOUS');

-- CreateTable
CREATE TABLE "Delivery" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "postVersionId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "state" "DeliveryState" NOT NULL DEFAULT 'PENDING',
    "remoteId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "nextRetryAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublishAttempt" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "outcome" "PublishAttemptOutcome" NOT NULL,
    "httpStatus" INTEGER,
    "errorCode" TEXT,
    "errorSummary" TEXT,
    "retryAfterSeconds" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublishAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "response" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_idempotencyKey_key" ON "Delivery"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Delivery_userId_state_idx" ON "Delivery"("userId", "state");

-- CreateIndex
CREATE INDEX "Delivery_postId_idx" ON "Delivery"("postId");

-- CreateIndex
CREATE INDEX "PublishAttempt_deliveryId_idx" ON "PublishAttempt"("deliveryId");

-- CreateIndex
CREATE UNIQUE INDEX "PublishAttempt_deliveryId_number_key" ON "PublishAttempt"("deliveryId", "number");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_userId_key_key" ON "IdempotencyRecord"("userId", "key");

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_postVersionId_fkey" FOREIGN KEY ("postVersionId") REFERENCES "PostVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishAttempt" ADD CONSTRAINT "PublishAttempt_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Guard against two active deliveries for the same version and platform
-- (concurrent publish requests with different idempotency keys). Not
-- expressible in the Prisma schema, so it lives only in this migration.
CREATE UNIQUE INDEX "Delivery_active_version_platform_key"
ON "Delivery"("postVersionId", "platform")
WHERE "state" IN ('PENDING', 'IN_PROGRESS', 'RETRY_WAITING', 'RECONCILIATION_REQUIRED');
