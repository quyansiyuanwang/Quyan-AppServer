import { describe, expect, it, vi } from "vitest";
import { checkRelayNodeReadiness, isNfsV4Mount } from "@/config/relay-node-readiness";
import type { Environment } from "@/config/env";
import { buildRuntimeConfig } from "@/config/env/runtime";
import path from "node:path";

function config(overrides: Record<string, unknown> = {}) {
  return {
    database: { url: "mysql://relay:secret@10.77.0.1:3306/app" },
    redis: { host: "10.77.0.1", port: 6379, password: "secret", db: 0 },
    runtime: { nodeRole: "relay", logging: { directory: "/var/lib/appserver-logs" } },
    ...overrides,
  } as unknown as Environment;
}

describe("relay node readiness", () => {
  it("defaults to primary and requires explicit production and shared-storage settings for relay", () => {
    const standalone = { PORT: "10001", NODE_ENV: "development" };
    expect(buildRuntimeConfig(standalone).nodeRole).toBe("primary");
    const relay = {
      ...standalone,
      APPSERVER_NODE_ROLE: "relay",
      NODE_ENV: "production",
      ROOT_DOMAIN: "fixture.test",
      SERVER_LOG_DIR: path.resolve("..", "..", "..", "relay-log-fixture"),
      SERVER_LOG_NODE_ID: "relay-2",
      REDIS_HOST: "10.77.0.1",
      REDIS_DB: "0",
    };
    expect(buildRuntimeConfig(relay)).toMatchObject({ nodeRole: "relay", logging: { nodeId: "relay-2" } });
    for (const overrides of [
      { NODE_ENV: "development" },
      { SERVER_LOG_DIR: "./logs" },
      { REDIS_DB: "" },
      { TRUST_PROXY_HOPS: "2" },
      { APPSERVER_NODE_ROLE: "standby" },
    ]) {
      expect(() => buildRuntimeConfig({ ...relay, ...overrides })).toThrow();
    }
  });

  it("does not probe databases when the NFS gate fails", async () => {
    const query = vi.fn();
    const pingRedis = vi.fn();
    await expect(
      checkRelayNodeReadiness(config(), query, {
        pingRedis,
        checkLogs: () => {
          throw new Error("Shared logs require a writable NFSv4 mount");
        },
      }),
    ).rejects.toThrow("writable NFSv4 mount");
    expect(query).not.toHaveBeenCalled();
    expect(pingRedis).not.toHaveBeenCalled();
  });

  it("recognizes exact NFSv4 mount points including mountinfo escaping", () => {
    const mountInfo = String.raw`36 25 0:32 / /var/lib/appserver\040logs rw,relatime - nfs4 10.77.0.1:/logs rw,vers=4.1`;
    expect(isNfsV4Mount(mountInfo, "/var/lib/appserver logs", "10.77.0.1")).toBe(true);
    expect(isNfsV4Mount(mountInfo, "/var/lib/appserver logs", "10.77.0.3")).toBe(false);
    expect(isNfsV4Mount(mountInfo, "/var/lib/appserver")).toBe(false);
    expect(isNfsV4Mount(mountInfo.replace("nfs4", "ext4"), "/var/lib/appserver logs")).toBe(false);
    expect(isNfsV4Mount(mountInfo.replace("rw,relatime", "ro,relatime"), "/var/lib/appserver logs")).toBe(false);
  });

  it("requires same private peer and checks shared dependencies", async () => {
    const query = vi.fn().mockResolvedValue([{ result: 1 }]);
    const checkLogs = vi.fn();
    const pingRedis = vi.fn().mockResolvedValue(undefined);
    await checkRelayNodeReadiness(config(), query, { checkLogs, pingRedis });
    expect(query).toHaveBeenCalledOnce();
    expect(checkLogs).toHaveBeenCalledOnce();
    expect(pingRedis).toHaveBeenCalledWith(config().redis);
  });

  it.each([
    ["local MySQL", config({ database: { url: "mysql://relay:secret@localhost:3306/app" } })],
    ["local MySQL socket", config({ database: { url: "mysql://relay:secret@10.77.0.1/app?socket=/tmp/mysql.sock" } })],
    ["different private peers", config({ redis: { host: "10.77.0.3", port: 6379, password: "secret", db: 0 } })],
    ["missing Redis password", config({ redis: { host: "10.77.0.1", port: 6379, password: "", db: 0 } })],
  ])("refuses %s without falling back to local dependencies", async (_label, invalid) => {
    const query = vi.fn();
    await expect(
      checkRelayNodeReadiness(invalid as Environment, query, {
        checkLogs: vi.fn(),
        pingRedis: vi.fn(),
      }),
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it("fails readiness when the shared database or Redis check fails", async () => {
    await expect(
      checkRelayNodeReadiness(
        config(),
        async () => {
          throw new Error("secret DB host");
        },
        {
          checkLogs: vi.fn(),
          pingRedis: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).rejects.toThrow("Relay node MySQL check failed");
    await expect(
      checkRelayNodeReadiness(config(), async () => undefined, {
        checkLogs: vi.fn(),
        pingRedis: vi.fn().mockRejectedValue(new Error("redis secret")),
      }),
    ).rejects.toThrow("Relay node Redis check failed");
  });
});
