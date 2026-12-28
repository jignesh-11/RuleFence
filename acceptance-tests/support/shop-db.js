/* Minimal Prisma fixture helper for RuleFence's local dev SQLite acceptance tests.
 * Append-only / non-destructive: reads state and updates Sync Status on the explicitly configured
 * dev shop only — never deletes, truncates, or drops rows.
 */
const path = require("path");
const { pathToFileURL } = require("url");

const repoRoot = path.resolve(__dirname, "..", "..");
let prismaPromise = null;

async function getPrisma() {
  if (!prismaPromise) {
    prismaPromise = (async () => {
      const clientPath = path.join(repoRoot, "node_modules", "@prisma", "client", "index.js");
      const { PrismaClient } = await import(pathToFileURL(clientPath).href);
      return new PrismaClient();
    })();
  }
  return prismaPromise;
}

function getTargetShopDomain() {
  const fromEnv = (process.env.ACCEPTANCE_SHOP_DOMAIN || "").trim().toLowerCase();
  if (fromEnv) return fromEnv;
  return null;
}

async function resolveShop() {
  const prisma = await getPrisma();
  const domain = getTargetShopDomain();
  if (domain) {
    const shop = await prisma.shop.findUnique({
      where: { shop: domain },
      select: { id: true, shop: true, planTier: true, syncStatus: true, currencyCode: true },
    });
    if (!shop) {
      throw new Error(
        `[acceptance/shop-db] Shop "${domain}" not found in local database. Install the app on that dev store first.`,
      );
    }
    return shop;
  }

  const shops = await prisma.shop.findMany({
    select: { id: true, shop: true, planTier: true, syncStatus: true, currencyCode: true },
    take: 2,
  });
  if (shops.length === 0) {
    throw new Error(
      "[acceptance/shop-db] No installed Shop found in local database. Set ACCEPTANCE_SHOP_DOMAIN or open the app in a dev store.",
    );
  }
  if (shops.length > 1) {
    throw new Error(
      "[acceptance/shop-db] Multiple Shops found in local database. Set ACCEPTANCE_SHOP_DOMAIN explicitly.",
    );
  }
  return shops[0];
}

async function getRuleCountForShop(shopId) {
  const prisma = await getPrisma();
  return prisma.rule.count({ where: { shopId } });
}

async function setShopSyncStatus(shopId, syncStatus, syncError = null) {
  const prisma = await getPrisma();
  return prisma.shop.update({
    where: { id: shopId },
    data: { syncStatus, syncError },
    select: { id: true, shop: true, syncStatus: true },
  });
}

async function disconnect() {
  if (!prismaPromise) return;
  const prisma = await prismaPromise;
  prismaPromise = null;
  await prisma.$disconnect();
}

module.exports = {
  resolveShop,
  getRuleCountForShop,
  setShopSyncStatus,
  disconnect,
};
