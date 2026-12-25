-- Garment designs (bathrobes) are sized by a label (S, M, L, XL...) and a GSM, not by length x width.
-- SQLite cannot drop NOT NULL in place, so DesignSize is rebuilt with widthCm/lengthCm optional and a
-- new optional "label". Every existing size keeps its width, length, GSM and order, with no label.
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_DesignSize" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "designId" INTEGER NOT NULL,
    "label" TEXT,
    "widthCm" REAL,
    "lengthCm" REAL,
    "gsm" REAL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "DesignSize_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_DesignSize" ("designId", "gsm", "id", "lengthCm", "sortOrder", "widthCm") SELECT "designId", "gsm", "id", "lengthCm", "sortOrder", "widthCm" FROM "DesignSize";
DROP TABLE "DesignSize";
ALTER TABLE "new_DesignSize" RENAME TO "DesignSize";
CREATE INDEX "DesignSize_designId_idx" ON "DesignSize"("designId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
