-- Who a Supervisor handed the quote to. Empty = still with whoever created it.
ALTER TABLE "Quote" ADD COLUMN "assignedToId" INTEGER REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- When the quote was won or lost. Until now the report used "updatedAt", which any later change moved.
ALTER TABLE "Quote" ADD COLUMN "outcomeAt" DATETIME;
UPDATE "Quote" SET "outcomeAt" = "updatedAt" WHERE "status" IN ('CONVERTED_TO_ORDER', 'LOST_PRICE', 'LOST_MOQ', 'LOST_LEAD_TIME');

-- "updatedAt" is now shown as "Last edited" and counts changes to the sets too. Earlier set changes were
-- only recorded for quotes already approved or sent (as revisions), so take those into account.
UPDATE "Quote" SET "updatedAt" = (SELECT MAX("createdAt") FROM "QuoteRevision" WHERE "quoteId" = "Quote"."id")
WHERE "updatedAt" < (SELECT MAX("createdAt") FROM "QuoteRevision" WHERE "quoteId" = "Quote"."id");
