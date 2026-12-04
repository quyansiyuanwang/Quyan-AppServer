import { accessSync, constants, lstatSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import Redis from "ioredis";
import type { Environment } from "./env";

const PROBE_TIMEOUT_MS = 8_000;
const MOUNTINFO = "/proc/self/mountinfo";

/** Require an exact NFSv4 mount rather than an underlying local directory. */
export function isNfsV4Mount(mountInfo: string, directory: string, expectedPeer?: string): boolean {
  return mountInfo.split("\n").some((line) => {
    const [mount, filesystem] = line.split(" - ");
    const [, , , , encodedMountPoint, mountOptions] = mount.split(" ");
    const mountPoint = encodedMountPoint?.replace(/\\([0-7]{3})/g, (_, octal: string) =>
      String.fromCharCode(Number.parseInt(octal, 8)),
    );
    const [type, source, options] = filesystem?.split(" ") ?? [];
    return (
      mountPoint === directory &&
      mountOptions?.split(",").includes("rw") &&
      (!expectedPeer || source?.startsWith(`${expectedPeer}:/`)) &&
      (type === "nfs4" || (type === "nfs" && /(?:^|,)vers=4(?:\.[0-9]+)?(?:,|$)/.test(options ?? "")))
    );
  });
}

export function assertSharedLogDirectory(runtime: Environment["runtime"], expectedPeer?: string): void {
  const directory = runtime.logging.directory;
  try {
    if (
      runtime.nodeRole === "relay" &&
      (process.platform !== "linux" ||
        !isNfsV4Mount(readFileSync(MOUNTINFO, "utf8"), directory, expectedPeer) ||
        statfsSync(directory).type !== 0x6969)
    )
      throw new Error("not an NFSv4 mount");
    if (!lstatSync(directory).isDirectory() || realpathSync(directory) !== directory)
      throw new Error("not a canonical directory");
    accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Error(
      runtime.nodeRole === "relay"
        ? "Shared logs require a writable NFSv4 mount from the WireGuard peer at SERVER_LOG_DIR"
        : "Shared logs require a writable, canonical SERVER_LOG_DIR",
    );
  }
}

function assertSharedEndpoint(host: string | undefined, kind: "MySQL" | "Redis"): void {
  // Require a literal WireGuard IPv4 peer to rule out local fallbacks and DNS drift.
  const parts = host?.split(".").map(Number) ?? [];
  if (
    !host ||
    isIP(host) !== 4 ||
    !(
      parts[0] === 10 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168)
    )
  )
    throw new Error(`${kind} must use the original server's private WireGuard IPv4 address`);
}

export async function pingSharedRedis(config: Environment["redis"]): Promise<void> {
  const client = new Redis({
    host: config.host,
    port: config.port,
    enableReadyCheck: false,
    lazyConnect: true,
    connectTimeout: PROBE_TIMEOUT_MS,
    commandTimeout: PROBE_TIMEOUT_MS,
    retryStrategy: () => null,
    enableOfflineQueue: false,
  });
  // Surface only a component-level diagnostic; raw driver errors can include connection details.
  client.on("error", () => {});
  try {
    await client.connect();
    if (!config.password || (await client.auth(config.password)) !== "OK")
      throw new Error("Redis authentication failed");
    await client.select(config.db);
    if ((await client.ping()) !== "PONG") throw new Error("unexpected Redis reply");
  } finally {
    client.disconnect();
  }
}

async function probe(label: string, check: () => Promise<unknown>): Promise<void> {
  const timer = new AbortController();
  try {
    await Promise.race([
      check(),
      delay(PROBE_TIMEOUT_MS, undefined, { signal: timer.signal }).then(() => {
        throw new Error("probe timed out");
      }),
    ]);
  } catch {
    throw new Error(`Relay node ${label} check failed`);
  } finally {
    timer.abort();
  }
}

export async function checkRelayNodeReadiness(
  config: Environment,
  queryDatabase: () => Promise<unknown>,
  dependencies = { checkLogs: assertSharedLogDirectory, pingRedis: pingSharedRedis },
): Promise<void> {
  let databaseUrl: URL;
  try {
    databaseUrl = new URL(config.database.url);
  } catch {
    throw new Error("Relay node DATABASE_URL is invalid");
  }
  if (
    databaseUrl.protocol !== "mysql:" ||
    [...databaseUrl.searchParams.keys()].some((key) => key.toLowerCase() === "socket")
  )
    throw new Error("Relay node requires a TCP MySQL DATABASE_URL without a socket override");
  const databaseHost = databaseUrl.hostname;
  assertSharedEndpoint(databaseHost, "MySQL");
  assertSharedEndpoint(config.redis.host, "Redis");
  if (databaseHost !== config.redis.host) throw new Error("Relay MySQL and Redis must use the same WireGuard peer");
  if (!Number.isSafeInteger(config.redis.port) || config.redis.port < 1 || config.redis.port > 65535)
    throw new Error("Relay node REDIS_PORT is invalid");
  if (!config.redis.password) throw new Error("Relay node requires Redis authentication (REDIS_PASSWORD)");
  if (!Number.isSafeInteger(config.redis.db) || config.redis.db < 0) throw new Error("Relay node REDIS_DB is invalid");
  dependencies.checkLogs(config.runtime, databaseHost);
  await Promise.all([probe("MySQL", queryDatabase), probe("Redis", () => dependencies.pingRedis(config.redis))]);
}
