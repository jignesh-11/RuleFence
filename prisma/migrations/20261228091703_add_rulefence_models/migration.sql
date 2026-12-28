-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "planTier" TEXT NOT NULL DEFAULT 'free',
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "syncStatus" TEXT NOT NULL DEFAULT 'synced',
    "syncError" TEXT,
    "validationId" TEXT,
    "metafieldDigest" TEXT,
    "nextRuleKey" INTEGER NOT NULL DEFAULT 1,
    "lastInstalledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uninstalledAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Rule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopId" TEXT NOT NULL,
    "compactKey" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'order_min_max_subtotal',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "minAmountMinor" INTEGER,
    "maxAmountMinor" INTEGER,
    "minQuantity" INTEGER,
    "maxQuantity" INTEGER,
    "casePackMultiple" INTEGER,
    "scopeType" TEXT NOT NULL DEFAULT 'all',
    "scopeIdsJson" TEXT,
    "customMessage" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Rule_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "WebhookReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "webhookId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "Shop_shop_key" ON "Shop"("shop");

-- CreateIndex
CREATE INDEX "Rule_shopId_enabled_priority_idx" ON "Rule"("shopId", "enabled", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "Rule_id_shopId_key" ON "Rule"("id", "shopId");

-- CreateIndex
CREATE UNIQUE INDEX "Rule_shopId_compactKey_key" ON "Rule"("shopId", "compactKey");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookReceipt_webhookId_key" ON "WebhookReceipt"("webhookId");

-- CreateIndex
CREATE INDEX "WebhookReceipt_shop_receivedAt_idx" ON "WebhookReceipt"("shop", "receivedAt");

-- CreateIndex
CREATE INDEX "Session_shop_idx" ON "Session"("shop");
