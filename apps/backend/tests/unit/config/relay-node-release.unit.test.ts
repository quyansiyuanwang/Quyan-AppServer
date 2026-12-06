import { afterEach, describe, expect, it, vi } from "vitest";
import type { Environment } from "@/config/env";
import { assertPrimaryReleaseMatches, createPrimaryReleaseHeartbeat } from "@/config/relay-node-release";

const redis = {} as Environment["redis"];
const localSha = "a".repeat(40);
const otherSha = "b".repeat(40);
const id = "11111111-2222-3333-4444-555555555555";
const siblingId = "22222222-2222-3333-4444-555555555555";
const ready = `${localSha}:${id}:ready`;
const starting = `${localSha}:${siblingId}:starting`;

function store() {
  return { renew: vi.fn().mockResolvedValue(1), remove: vi.fn().mockResolvedValue(1) };
}

const gate = (leases: unknown) =>
  assertPrimaryReleaseMatches(redis, localSha, { read: vi.fn().mockResolvedValue(leases) });

afterEach(() => vi.useRealTimers());

describe("primary release startup gate", () => {
  it("allows a ready matching primary and same-version PM2 overlap", async () => {
    await expect(gate([ready])).resolves.toBeUndefined();
    await expect(gate([starting, ready, `${localSha}:${siblingId}:ready`])).resolves.toBeUndefined();
  });

  it.each([
    [[], "no live primary release"],
    [[starting], "not ready yet"],
    [[`${otherSha}:${id}:ready`], "release mismatch"],
    [[ready, `${otherSha}:${siblingId}:starting`], "release mismatch"],
    [[ready, `${otherSha}:${siblingId}:ready`], "release mismatch"],
    [[ready, `unknown:${siblingId}:starting`], "could not verify"],
    [[42], "could not verify"],
  ])("blocks startup for %j", async (leases, reason) => {
    await expect(gate(leases)).rejects.toThrow(reason);
  });

  it("fails without reading Redis if the local build identity is unknown", async () => {
    const read = vi.fn();
    await expect(assertPrimaryReleaseMatches(redis, "unknown", { read })).rejects.toThrow("full release SHA");
    expect(read).not.toHaveBeenCalled();
  });

  it("does not expose Redis errors", async () => {
    const read = vi.fn().mockRejectedValue(new Error("driver endpoint and credentials"));
    await expect(assertPrimaryReleaseMatches(redis, localSha, { read })).rejects.toThrow(
      /^Relay could not read the primary release status from shared Redis$/,
    );
  });
});

describe("primary release heartbeat", () => {
  it("renews the same worker's ready lease and removes just its members on stop", async () => {
    vi.useFakeTimers();
    const publisher = store();
    const heartbeat = createPrimaryReleaseHeartbeat(redis, localSha, vi.fn(), publisher);
    await heartbeat.start();
    const startMember = publisher.renew.mock.calls[0][0] as string;
    expect(startMember).toMatch(new RegExp(`^${localSha}:.+:starting$`));
    const readyMember = startMember.replace(/:starting$/, ":ready");
    await heartbeat.markReady();
    expect(publisher.renew).toHaveBeenNthCalledWith(2, startMember, readyMember);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(publisher.renew).toHaveBeenNthCalledWith(3, startMember, readyMember);
    await heartbeat.stop();
    expect(publisher.remove).toHaveBeenCalledExactlyOnceWith([startMember, readyMember]);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(publisher.renew).toHaveBeenCalledTimes(3);
  });

  it("rejects unregistered primary startup without starting periodic writes", async () => {
    vi.useFakeTimers();
    const publisher = store();
    publisher.renew.mockRejectedValueOnce(new Error("driver detail"));
    const heartbeat = createPrimaryReleaseHeartbeat(redis, localSha, vi.fn(), publisher);
    await expect(heartbeat.start()).rejects.toThrow(/^Primary could not register its release in shared Redis$/);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(publisher.renew).toHaveBeenCalledTimes(1);
  });

  it("retries a transient heartbeat failure without leaking its Redis error", async () => {
    vi.useFakeTimers();
    const publisher = store();
    const warn = vi.fn();
    const heartbeat = createPrimaryReleaseHeartbeat(redis, localSha, warn, publisher);
    await heartbeat.start();
    publisher.renew.mockRejectedValueOnce(new Error("driver credential"));
    await heartbeat.markReady();
    expect(warn).toHaveBeenCalledExactlyOnceWith("Primary release heartbeat failed; Relay startup may be blocked");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(publisher.renew).toHaveBeenCalledTimes(3);
    expect(publisher.renew.mock.calls[2]).toEqual(publisher.renew.mock.calls[1]);
    await heartbeat.stop();
  });

  it("uses independent lease identities for concurrent workers and flags unknown builds", async () => {
    const publisher = store();
    const workers = [localSha, "unknown"].map((sha) => createPrimaryReleaseHeartbeat(redis, sha, vi.fn(), publisher));
    try {
      await Promise.all(workers.map((worker) => worker.start()));
      const members = publisher.renew.mock.calls.map(([member]) => member as string);
      expect(members[0].split(":")[1]).not.toBe(members[1].split(":")[1]);
      expect(members[1]).toMatch(/^unknown:.+:starting$/);
    } finally {
      await Promise.all(workers.map((worker) => worker.stop()));
    }
  });
});
