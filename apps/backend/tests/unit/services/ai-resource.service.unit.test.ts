import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "@/config/env";
import { buildAiResourcesConfig } from "@/config/env/ai-resources";
import { AIResourceService, aiResourceContext, AI_LEASE_HEADER } from "@/services/infrastructure/ai-resource.service";

const services: AIResourceService[] = [];
function create(source: Record<string, string> = {}, rss = () => 0) {
  const service = new AIResourceService(
    buildAiResourcesConfig({ AI_MAX_ACTIVE_REQUESTS: "1", AI_MAX_QUEUED_REQUESTS: "1", ...source }),
    rss,
  );
  services.push(service);
  return service;
}
afterEach(() => {
  services.splice(0).forEach((service) => service.stop());
  vi.useRealTimers();
});
describe("AI resource admission", () => {
  it("reports admission, queue saturation, actual wait time and memory-pressure timeout", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    let rss = 0;
    const service = create({ AI_QUEUE_TIMEOUT_MS: "20" }, () => rss);
    const observation = vi.fn();
    const lease = await service.acquire(undefined, observation);
    expect(observation).toHaveBeenLastCalledWith(
      expect.objectContaining({ result: "admitted", active: 1, limit: 1, waitMs: 0 }),
    );
    const pending = service.acquire(undefined, observation);
    await expect(service.acquire(undefined, observation)).rejects.toMatchObject({ statusCode: 429 });
    expect(observation).toHaveBeenLastCalledWith(
      expect.objectContaining({ result: "queue-full", queued: 1, queueLimit: 1 }),
    );
    await vi.advanceTimersByTimeAsync(7);
    lease.release();
    (await pending).release();
    expect(observation).toHaveBeenLastCalledWith(expect.objectContaining({ result: "admitted", waitMs: 7 }));
    rss = 600 * 1024 * 1024;
    service.sample();
    const timedOut = expect(service.acquire(undefined, observation)).rejects.toMatchObject({ statusCode: 429 });
    await vi.advanceTimersByTimeAsync(21);
    await timedOut;
    expect(observation).toHaveBeenLastCalledWith(
      expect.objectContaining({ result: "queue-timeout", memoryPressure: true, active: 0, waitMs: 20, timeoutMs: 20 }),
    );
  });
  it("honors larger active budgets in actual admission and allows zero waiters", async () => {
    const service = create({ AI_MAX_ACTIVE_REQUESTS: "8", AI_MAX_QUEUED_REQUESTS: "0" });
    const leases = await Promise.all(Array.from({ length: 8 }, () => service.acquire()));
    expect(service.snapshot().active).toBe(8);
    await expect(service.acquire()).rejects.toMatchObject({ statusCode: 429 });
    leases.forEach((lease) => lease.release());
    expect(service.snapshot().active).toBe(0);
  });

  it("bounds active/queued work, releases once and admits FIFO", async () => {
    const service = create();
    const first = await service.acquire();
    const second = service.acquire();
    await expect(service.acquire()).rejects.toMatchObject({ statusCode: 429 });
    expect(service.snapshot()).toMatchObject({ active: 1, queued: 1 });
    first.release();
    first.release();
    const lease = await second;
    expect(service.snapshot()).toMatchObject({ active: 1, queued: 0 });
    lease.release();
    expect(service.snapshot().active).toBe(0);
  });
  it("cancels waiters and times out bounded queues", async () => {
    vi.useFakeTimers();
    const service = create({ AI_QUEUE_TIMEOUT_MS: "10" });
    const first = await service.acquire();
    const controller = new AbortController();
    const waiting = service.acquire(controller.signal);
    const cancelled = expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await cancelled;
    expect(service.snapshot().queued).toBe(0);
    const timeout = expect(service.acquire()).rejects.toMatchObject({ statusCode: 429 });
    await vi.advanceTimersByTimeAsync(11);
    await timeout;
    first.release();
  });
  it("uses RSS hysteresis without killing existing work", async () => {
    let rss = 0;
    const service = create({ AI_MAX_QUEUED_REQUESTS: "0" }, () => rss);
    const lease = await service.acquire();
    rss = 513 * 1024 * 1024;
    service.sample();
    expect(lease.active).toBe(true);
    await expect(service.acquire()).rejects.toMatchObject({ statusCode: 429 });
    lease.release();
    rss = 480 * 1024 * 1024;
    service.sample();
    expect(service.tryAcquire()).toBeUndefined();
    rss = 448 * 1024 * 1024;
    service.sample();
    service.tryAcquire()!.release();
  });
  it("queues during memory pressure and resumes FIFO only below the resume watermark", async () => {
    vi.useFakeTimers();
    const config = buildAiResourcesConfig({});
    let rss = config.memory.highWatermarkBytes;
    const service = create({ AI_MAX_QUEUED_REQUESTS: "2" }, () => rss);
    const first = service.acquire();
    const second = service.acquire();
    expect(service.snapshot()).toMatchObject({ active: 0, queued: 2, pressured: true });
    await expect(service.acquire()).rejects.toMatchObject({ statusCode: 429, retryAfter: 1 });
    rss = config.memory.highWatermarkBytes - 1;
    await vi.advanceTimersByTimeAsync(config.memory.sampleIntervalMs);
    expect(service.snapshot()).toMatchObject({ active: 0, queued: 2, pressured: true });
    rss = config.memory.resumeWatermarkBytes;
    await vi.advanceTimersByTimeAsync(config.memory.sampleIntervalMs);
    const firstLease = await first;
    expect(firstLease.waitedMs).toBe(config.memory.sampleIntervalMs * 2);
    expect(service.snapshot()).toMatchObject({ active: 1, queued: 1, pressured: false });
    firstLease.release();
    (await second).release();
    expect(service.snapshot()).toMatchObject({ active: 0, queued: 0 });
  });
  it("bounds memory-pressure waits by timeout and cancellation", async () => {
    vi.useFakeTimers();
    const service = create({ AI_QUEUE_TIMEOUT_MS: "10" }, () => 600 * 1024 * 1024);
    const controller = new AbortController();
    const cancelled = expect(service.acquire(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await cancelled;
    expect(service.snapshot().queued).toBe(0);
    const timedOut = expect(service.acquire()).rejects.toMatchObject({ statusCode: 429, retryAfter: 1 });
    await vi.advanceTimersByTimeAsync(10);
    await timedOut;
    expect(service.snapshot()).toMatchObject({ active: 0, queued: 0, pressured: true });
  });
  it("binds internal hops to live roots, authorization and paths; capabilities are one-use", async () => {
    const service = create();
    const lease = await service.acquire();
    const url = `https://${env.runtime.trustedRootDomains[0]}/relay/proxy/v1/chat/completions`;
    const headers = aiResourceContext.run(lease, () => service.hopHeaders(url, "Bearer fixture-only"));
    const ticket = headers[AI_LEASE_HEADER];
    expect(service.consumeHop("forged", new URL(url).pathname, "Bearer fixture-only")).toBeUndefined();
    expect(service.consumeHop(ticket, new URL(url).pathname, "Bearer wrong")).toBeUndefined();
    const hop = service.consumeHop(ticket, new URL(url).pathname, "Bearer fixture-only")!;
    expect(hop.lease).toBe(lease);
    expect(service.consumeHop(ticket, new URL(url).pathname, "Bearer fixture-only")).toBeUndefined();
    lease.release();
    expect(service.snapshot().active).toBe(1);
    hop.release();
    hop.release();
    expect(service.snapshot().active).toBe(0);
    expect(service.consumeHop(ticket, new URL(url).pathname, "Bearer fixture-only")).toBeUndefined();
  });
});
