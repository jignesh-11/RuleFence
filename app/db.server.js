import { PrismaClient } from "@prisma/client";

export function withServerlessPoolParams(rawUrl, isVercel = Boolean(process.env.VERCEL)) {
  if (
    typeof rawUrl !== "string" ||
    (!rawUrl.startsWith("postgres://") && !rawUrl.startsWith("postgresql://"))
  ) {
    return rawUrl;
  }
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("connect_timeout")) {
      parsed.searchParams.set("connect_timeout", "30");
    }
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", "30");
    }
    if (isVercel && !parsed.searchParams.has("connection_limit")) {
      parsed.searchParams.set("connection_limit", "1");
    }
    if (parsed.hostname.includes("-pooler.") && !parsed.searchParams.has("pgbouncer")) {
      parsed.searchParams.set("pgbouncer", "true");
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function createPrismaClient() {
  const rawUrl = process.env.DATABASE_URL || "";
  const effectiveUrl = withServerlessPoolParams(rawUrl);
  const client = effectiveUrl && effectiveUrl !== rawUrl
    ? new PrismaClient({ datasources: { db: { url: effectiveUrl } } })
    : new PrismaClient();
  if (rawUrl.startsWith("file:")) {
    // Configure SQLite busy_timeout via parameterized tagged query to tolerate short lock contention.
    client.$queryRaw`PRAGMA busy_timeout = 5000;`.catch((err) => {
      console.warn("[rulefence] Failed to set SQLite busy_timeout:", err?.message || "unknown error");
    });
  }
  return client;
}

if (!globalThis.prismaGlobal) {
  globalThis.prismaGlobal = createPrismaClient();
}

const prisma = globalThis.prismaGlobal;

export default prisma;
