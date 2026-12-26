-- Up to three purchase order files per quote, and the email settings of the alerts. Only new tables; the
-- purchase orders already on file are copied, and the old columns are left as they are.
-- CreateTable
CREATE TABLE "PurchaseOrderFile" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "quoteId" INTEGER NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "data" BLOB NOT NULL,
    "uploadedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploadedById" INTEGER,
    CONSTRAINT "PurchaseOrderFile_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PurchaseOrderFile_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Mailbox" (
    "id" INTEGER NOT NULL PRIMARY KEY DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "email" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "senderName" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AlertSetting" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "email" BOOLEAN NOT NULL DEFAULT true,
    "alsoTo" TEXT NOT NULL DEFAULT ''
);

-- CreateIndex
CREATE INDEX "PurchaseOrderFile_quoteId_idx" ON "PurchaseOrderFile"("quoteId");

-- The one file a quote could have until now
INSERT INTO "PurchaseOrderFile" ("quoteId", "fileName", "mimeType", "data", "uploadedAt", "uploadedById")
SELECT "id", COALESCE("purchaseOrderFileName", 'purchase-order'), COALESCE("purchaseOrderMimeType", 'application/octet-stream'), "purchaseOrderData", COALESCE("purchaseOrderUploadedAt", "updatedAt"), "purchaseOrderUploadedById"
FROM "Quote"
WHERE "purchaseOrderData" IS NOT NULL
ORDER BY "id";
