-- Rights an Admin has changed for a role or a person (none to begin with), and four masters that can
-- now be hidden. Only new tables and new columns.
-- CreateTable
CREATE TABLE "RoleRight" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "role" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "UserRight" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    CONSTRAINT "UserRight_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "RoleRight_role_name_key" ON "RoleRight"("role", "name");

-- CreateIndex
CREATE UNIQUE INDEX "UserRight_userId_name_key" ON "UserRight"("userId", "name");

-- AlterTable
ALTER TABLE "RawMaterial" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ItemType" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ProcessingCharge" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "AccessoryType" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
