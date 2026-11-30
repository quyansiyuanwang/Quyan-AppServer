import { createHash } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { RateLimiterService } from "@/services/infrastructure/rate-limiter.service";
import { DEVICE_LOGIN_POLICY } from "@/services/oauth/device-login-policy";
import { extractClientIp } from "@/util/ip-extractor";
import { TooManyRequestsError } from "@/util/errors";
import { skipResponseWrapper } from "@/util/response-wrapper";
import type { TypedRequest } from "@/types/express";

export const oauthDeviceRateLimit =
  (protocol: boolean) => async (request: Request, response: Response, next: NextFunction) => {
    try {
      const service = RateLimiterService.getInstance();
      const ip = createHash("sha256").update(extractClientIp(request)).digest("hex");
      const rules = [
        {
          key: `oauth:device:${protocol ? "authorize" : "verify"}:${ip}`,
          windowMinutes: DEVICE_LOGIN_POLICY.rateWindowSeconds / 60,
          maxRequests: protocol ? DEVICE_LOGIN_POLICY.authorizationLimit : DEVICE_LOGIN_POLICY.verificationLimit,
          reason: "RATE_LIMIT_EXCEEDED",
        },
      ];
      await service.consumeRedisWindowRateLimit(rules);
      const result = await service.checkRedisWindowRateLimit(rules);
      if (!result.allowed) {
        if (protocol) {
          skipResponseWrapper(request as TypedRequest);
          response
            .status(429)
            .set("Retry-After", String(result.retryAfter || DEVICE_LOGIN_POLICY.rateWindowSeconds))
            .json({ error: "slow_down", error_description: "Too many device authorization requests" });
          return;
        }
        throw new TooManyRequestsError(undefined, result.retryAfter);
      }
      next();
    } catch (error) {
      next(error);
    }
  };
