-- Approval flow: posts can be sent for approval and approved before scheduling.
ALTER TYPE "PostStatus" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL';
ALTER TYPE "PostStatus" ADD VALUE IF NOT EXISTS 'APPROVED';

ALTER TABLE "Post" ADD COLUMN "approvalNote" TEXT;
ALTER TABLE "Post" ADD COLUMN "approvalRequestedAt" TIMESTAMP(3);
ALTER TABLE "Post" ADD COLUMN "approvedAt" TIMESTAMP(3);
