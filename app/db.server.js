import { PrismaClient } from "@prisma/client";

function createPrismaClient() {
  const client = new PrismaClient();
  const dbUrl = process.env.DATABASE_URL || "";
  if (dbUrl.startsWith("file:")) {
    // Configure SQLite busy_timeout via parameterized tagged query to tolerate short lock contention.
    client.$queryRaw`PRAGMA busy_timeout = 5000;`.catch(() => undefined);
  }
  return client;
}

if (process.env.NODE_ENV !== "production") {
  if (!global.prismaGlobal) {
    global.prismaGlobal = createPrismaClient();
  }
}

const prisma = global.prismaGlobal ?? createPrismaClient();

export default prisma;
