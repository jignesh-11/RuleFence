import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const sourceSchemaPath = path.join(rootDir, "prisma", "schema.prisma");
const outSchemaDir = path.join(rootDir, ".vercel-prisma");
const outSchemaPath = path.join(outSchemaDir, "schema.prisma");
const prismaBin = path.join(rootDir, "node_modules", "prisma", "build", "index.js");
const reactRouterBin = path.join(
  rootDir,
  "node_modules",
  "@react-router",
  "dev",
  "bin.js",
);

function runNode(scriptPath, args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function isPostgresUrl(value) {
  return (
    typeof value === "string" &&
    (value.startsWith("postgres://") || value.startsWith("postgresql://"))
  );
}

const rawSchema = fs.readFileSync(sourceSchemaPath, "utf8");
const providerPattern = /(\bdatasource\s+db\s*\{[\s\S]*?\bprovider\s*=\s*")sqlite(")/;
if (!providerPattern.test(rawSchema)) {
  console.error(
    'Expected datasource db { provider = "sqlite" } in prisma/schema.prisma.',
  );
  process.exit(1);
}

const postgresSchema = rawSchema.replace(providerPattern, "$1postgresql$2");
fs.mkdirSync(outSchemaDir, { recursive: true });
fs.writeFileSync(outSchemaPath, postgresSchema, "utf8");

console.log("[build-vercel] Generated PostgreSQL Prisma schema at .vercel-prisma/schema.prisma");
runNode(prismaBin, ["generate", "--schema", outSchemaPath]);

const shouldPushDb =
  process.env.VERCEL_ENV === "production" || process.env.PUSH_DB === "1";

if (shouldPushDb) {
  const migrationUrl =
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    "";

  if (!isPostgresUrl(migrationUrl)) {
    console.error(
      "[build-vercel] Missing or non-PostgreSQL DATABASE_URL (expected postgres:// or postgresql://).",
    );
    process.exit(1);
  }

  console.log("[build-vercel] Syncing PostgreSQL schema via prisma db push (safe mode)...");
  runNode(prismaBin, ["db", "push", "--skip-generate", "--schema", outSchemaPath], {
    DATABASE_URL: migrationUrl,
  });
} else {
  console.log(
    "[build-vercel] Skipping prisma db push (not production build; set PUSH_DB=1 to force).",
  );
}

console.log("[build-vercel] Building React Router app...");
runNode(reactRouterBin, ["build"]);
