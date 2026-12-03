-- Additive: every existing product stays MANUFACTURED (unchanged pricing).
ALTER TABLE "Product" ADD COLUMN "sourcingType" TEXT NOT NULL DEFAULT 'MANUFACTURED';
