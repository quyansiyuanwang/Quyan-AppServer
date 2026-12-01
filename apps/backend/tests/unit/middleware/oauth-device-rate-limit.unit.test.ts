import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
const limiter = vi.hoisted(() => ({ consumeRedisWindowRateLimit: vi.fn(), checkRedisWindowRateLimit: vi.fn() }));
vi.mock("@/services/infrastructure/rate-limiter.service", () => ({
  RateLimiterService: { getInstance: () => limiter },
}));
import { oauthDeviceRateLimit } from "@/middleware/oauth-device-rate-limit";

beforeEach(() => {
  vi.resetAllMocks();
  limiter.checkRedisWindowRateLimit.mockResolvedValue({ allowed: false, retryAfter: 30 });
});
describe("device authorization rate limits", () => {
  const fixture = () => {
    const response = {
      locals: {},
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };
    return {
      response,
      request: {
        headers: {},
        ip: "127.0.0.1",
        socket: { remoteAddress: "127.0.0.1" },
        res: response,
      } as unknown as Request,
    };
  };
  it("returns raw slow_down with Retry-After for the public protocol endpoint", async () => {
    const { request, response } = fixture();
    const next = vi.fn();
    await oauthDeviceRateLimit(true)(request, response as unknown as Response, next);
    expect(response.status).toHaveBeenCalledWith(429);
    expect(response.set).toHaveBeenCalledWith("Retry-After", "30");
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ error: "slow_down" }));
    expect(next).not.toHaveBeenCalled();
    expect(JSON.stringify(limiter.consumeRedisWindowRateLimit.mock.calls)).not.toContain("127.0.0.1");
  });
  it("keeps website failures in the business error pipeline", async () => {
    const { request, response } = fixture();
    const next = vi.fn();
    await oauthDeviceRateLimit(false)(request, response as unknown as Response, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
    expect(response.json).not.toHaveBeenCalled();
  });
  it("continues allowed requests and fails closed when the limiter fails", async () => {
    const { request, response } = fixture();
    const next = vi.fn();
    limiter.checkRedisWindowRateLimit.mockResolvedValue({ allowed: true });
    await oauthDeviceRateLimit(true)(request, response as unknown as Response, next);
    expect(next).toHaveBeenCalledWith();
    const failure = new Error("fixture unavailable");
    limiter.consumeRedisWindowRateLimit.mockRejectedValue(failure);
    await oauthDeviceRateLimit(true)(request, response as unknown as Response, next);
    expect(next).toHaveBeenLastCalledWith(failure);
  });
});
