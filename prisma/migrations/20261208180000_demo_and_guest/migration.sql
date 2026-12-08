-- Demo and guest mode for the public link on a CV.

-- A demo account is an ordinary user row, created per visitor and deleted
-- when they leave, so the existing per-user ownership checks isolate it.
ALTER TABLE "User" ADD COLUMN "isDemo" BOOLEAN NOT NULL DEFAULT false;

-- One shared, read-only showcase account that guest sessions read from.
ALTER TABLE "User" ADD COLUMN "isShowcase" BOOLEAN NOT NULL DEFAULT false;

-- Demo and guest sessions keep their mode across a refresh-token rotation.
ALTER TABLE "RefreshToken" ADD COLUMN "role" TEXT;
