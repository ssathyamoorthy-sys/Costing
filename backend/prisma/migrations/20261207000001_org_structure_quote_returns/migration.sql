-- Additive only: nothing existing changes. Every current user has no manager (managerId NULL)
-- and no quote has any "returned for correction" history yet.

-- Org structure: a merchandiser's manager (a SENIOR_MERCHANDISER).
ALTER TABLE "User" ADD COLUMN "managerId" INTEGER REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Send-back-for-correction history.
CREATE TABLE "QuoteReturn" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "quoteId" INTEGER NOT NULL,
    "remarks" TEXT NOT NULL,
    "returnedById" INTEGER NOT NULL,
    "returnedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resubmittedAt" DATETIME,
    CONSTRAINT "QuoteReturn_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QuoteReturn_returnedById_fkey" FOREIGN KEY ("returnedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "QuoteReturn_quoteId_idx" ON "QuoteReturn"("quoteId");
