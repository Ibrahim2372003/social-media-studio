-- Videos on a post: the row says which kind it is and how long it runs.
ALTER TABLE "PostMedia" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'IMAGE';
ALTER TABLE "PostMedia" ADD COLUMN "durationSeconds" INTEGER;
