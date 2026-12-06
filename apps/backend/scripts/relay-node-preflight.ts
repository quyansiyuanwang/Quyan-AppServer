import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";
import { assertSharedLogDirectory, checkRelayNodeReadiness } from "../src/config/relay-node-readiness";
import { assertPrimaryReleaseMatches } from "../src/config/relay-node-release";
import { BUILD_INFO } from "../src/generated/buildInfo";

async function main() {
  let env: typeof import("../src/config/env").env;
  try {
    ({ env } = await import("../src/config/env"));
  } catch {
    console.error("Production backend configuration is invalid; review the configured .env and process overrides");
    process.exit(1);
  }
  if (env.runtime.nodeRole !== "relay") {
    if (env.runtime.logging.nodeId) assertSharedLogDirectory(env.runtime);
    return;
  }

  const prisma = new PrismaClient({ datasources: { db: { url: env.database.url } } });
  try {
    await checkRelayNodeReadiness(env, () => prisma.$queryRaw`SELECT 1`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Relay dependency checks failed");
    // An expired driver probe may still be blocked in its native connection attempt.
    process.exit(1);
  }
  await prisma.$disconnect();

  const require = createRequire(import.meta.url);
  // Do not print subprocess output: Prisma can include database host and connection details.
  const status = spawnSync(
    "node",
    [require.resolve("prisma/build/index.js"), "migrate", "status", "--schema", "prisma/schema.prisma"],
    {
      env: { ...process.env, DATABASE_URL: env.database.url },
      stdio: "ignore",
      timeout: 20_000,
    },
  );
  if (status.status !== 0) {
    console.error(
      "Relay migration status check failed; verify the release and apply pending migrations on the primary server only",
    );
    process.exitCode = 1;
    return;
  }
  try {
    await assertPrimaryReleaseMatches(env.redis, BUILD_INFO.commitHash);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Relay primary release check failed");
    process.exitCode = 1;
    return;
  }
  console.log("Relay preflight passed: MySQL, Redis, NFSv4, migration status and matching primary release");
}

void main().catch(() => {
  console.error("Shared log or Prisma migration status check failed");
  process.exit(1);
});
