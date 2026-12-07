-- Additive only: four new tables for the product library and catalogues. Nothing existing changes.

CREATE TABLE "Design" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "collection" TEXT,
    "construction" TEXT,
    "composition" TEXT,
    "finish" TEXT,
    "packing" TEXT,
    "care" TEXT,
    "certifications" TEXT,
    "tags" TEXT,
    "moqPcs" INTEGER,
    "leadTimeDays" INTEGER,
    "colorwaysJson" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "productId" INTEGER,
    "itemTypeId" INTEGER,
    "createdById" INTEGER NOT NULL,
    "updatedById" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Design_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Design_itemTypeId_fkey" FOREIGN KEY ("itemTypeId") REFERENCES "ItemType" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Design_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Design_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "DesignSize" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "designId" INTEGER NOT NULL,
    "widthCm" REAL NOT NULL,
    "lengthCm" REAL NOT NULL,
    "gsm" REAL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "DesignSize_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DesignPhoto" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "designId" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "fileName" TEXT,
    "mimeType" TEXT NOT NULL,
    "data" BLOB NOT NULL,
    "thumbData" BLOB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DesignPhoto_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "Catalogue" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "customerId" INTEGER,
    "layout" TEXT NOT NULL DEFAULT 'FOUR_UP',
    "fieldsJson" TEXT NOT NULL DEFAULT '[]',
    "createdById" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Catalogue_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Catalogue_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "CatalogueItem" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "catalogueId" INTEGER NOT NULL,
    "designId" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "CatalogueItem_catalogueId_fkey" FOREIGN KEY ("catalogueId") REFERENCES "Catalogue" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CatalogueItem_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Design_code_key" ON "Design"("code");
CREATE INDEX "Design_status_idx" ON "Design"("status");
CREATE INDEX "DesignSize_designId_idx" ON "DesignSize"("designId");
CREATE INDEX "DesignPhoto_designId_sortOrder_idx" ON "DesignPhoto"("designId", "sortOrder");
CREATE UNIQUE INDEX "CatalogueItem_catalogueId_designId_key" ON "CatalogueItem"("catalogueId", "designId");
CREATE INDEX "CatalogueItem_catalogueId_sortOrder_idx" ON "CatalogueItem"("catalogueId", "sortOrder");
