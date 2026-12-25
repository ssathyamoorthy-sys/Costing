-- Proforma invoices made from a quote that has been sent to the customer. New tables only.
-- CreateTable
CREATE TABLE "ProformaInvoice" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "piNo" TEXT NOT NULL,
    "quoteId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "issuedAt" DATETIME,
    "piDate" DATETIME NOT NULL,
    "validUntil" DATETIME,
    "currency" TEXT NOT NULL,
    "buyerName" TEXT NOT NULL,
    "buyerAddress" TEXT,
    "consignee" TEXT,
    "buyerOrderNo" TEXT,
    "paymentTerms" TEXT,
    "deliveryTerms" TEXT,
    "shipment" TEXT,
    "portOfLoading" TEXT,
    "portOfDischarge" TEXT,
    "otherTerms" TEXT,
    "bankDetails" TEXT,
    "createdById" INTEGER NOT NULL,
    "updatedById" INTEGER NOT NULL,
    "cancelledAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProformaInvoice_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProformaInvoice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProformaInvoice_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProformaInvoiceItem" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "proformaId" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "quoteLineId" INTEGER,
    "itemIndex" INTEGER NOT NULL,
    "itemName" TEXT NOT NULL,
    "quality" TEXT NOT NULL,
    "pileYarn" TEXT NOT NULL,
    "size" TEXT NOT NULL,
    "gsm" REAL NOT NULL,
    "hsnCode" TEXT,
    "pieceWeightGrams" REAL,
    "color" TEXT NOT NULL,
    "articleRef" TEXT,
    "delivery" TEXT,
    "qty" INTEGER NOT NULL,
    "unitPrice" REAL NOT NULL,
    CONSTRAINT "ProformaInvoiceItem_proformaId_fkey" FOREIGN KEY ("proformaId") REFERENCES "ProformaInvoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProformaInvoiceItem_quoteLineId_fkey" FOREIGN KEY ("quoteLineId") REFERENCES "QuoteLine" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ProformaInvoice_piNo_key" ON "ProformaInvoice"("piNo");

-- CreateIndex
CREATE INDEX "ProformaInvoice_quoteId_idx" ON "ProformaInvoice"("quoteId");

