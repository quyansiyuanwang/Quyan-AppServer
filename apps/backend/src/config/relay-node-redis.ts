import { setTimeout as delay } from "node:timers/promises";
import Redis from "ioredis";
import type { Environment } from "./env";

export const RELAY_PROBE_TIMEOUT_MS = 8_000;

/** No offline queue or fallback: both roles must use the same authenticated logical database. */
export async function withAuthenticatedNodeRedis<T>(
  config: Environment["redis"],
  command: (client: Redis) => Promise<T>,
): Promise<T> {
  const client = new Redis({
    host: config.host,
    port: config.port,
    enableReadyCheck: false,
    lazyConnect: true,
    connectTimeout: RELAY_PROBE_TIMEOUT_MS,
    commandTimeout: RELAY_PROBE_TIMEOUT_MS,
    retryStrategy: () => null,
    enableOfflineQueue: false,
  });
  // Only callers emit component-level diagnostics; raw errors can contain connection details.
  client.on("error", () => {});
  const timer = new AbortController();
  try {
    return await Promise.race([
      (async () => {
        await client.connect();
        if (!config.password || (await client.auth(config.password)) !== "OK")
          throw new Error("Redis authentication failed");
        await client.select(config.db);
        return command(client);
      })(),
      delay(RELAY_PROBE_TIMEOUT_MS, undefined, { signal: timer.signal }).then(() => {
        throw new Error("Shared Redis check timed out");
      }),
    ]);
  } finally {
    timer.abort();
    client.disconnect();
  }
}
