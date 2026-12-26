import type { AIRequestLogCapacitySnapshotDto } from "@/api/dto/relay/ai-request-log.dto";
import type { AIRequestLogCapacityResult } from "@/constant/ai-request-log";
import { getAIResourceConfig } from "@/services/infrastructure/ai-resource-config.service";
import { aiResourceContext, aiAbortError } from "@/services/infrastructure/ai-resource.service";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "crypto";
import { LockBackendUnavailableError, TooManyRequestsError } from "@/util/errors";
import logger from "@/util/logger";
import { RedisService } from "@/services/infrastructure/redis.service";
import {
  GLOBAL_IMAGE_CONCURRENCY_RESOURCE_ID,
  GLOBAL_CONCURRENCY_STATUS_USER_ID,
} from "./utils/relay-concurrency.constants";
import type { RelayConcurrencyLease, RelayCapacityPolicy } from "./types/relay-proxy.types";

export type AcquireConcurrencyParams = RelayCapacityPolicy;

export interface GetConcurrencyStatusParams {
  userId?: string;
  limits: Record<string, unknown>;
}

export class RelayConcurrencyService {
  constructor(private readonly redis: RedisService = RedisService.getInstance()) {}

  static getConcurrencyKey(userId: string, scope: "default" | "image"): string {
    const resourceId = scope === "image" ? GLOBAL_IMAGE_CONCURRENCY_RESOURCE_ID : userId;
    return `relay:concurrency:${scope}:${resourceId}`;
  }

  async acquire(
    params: AcquireConcurrencyParams,
    observe?: (snapshot: AIRequestLogCapacitySnapshotDto) => void,
  ): Promise<RelayConcurrencyLease> {
    const { userId, scope, maxConcurrency, enableQueue, slotTtlSeconds } = params;
    const root = aiResourceContext.getStore();
    const signal = root?.signal;
    const queueTimeout = root
      ? Math.max(0, Math.min(params.queueTimeout, getAIResourceConfig().aiResources.queueTimeoutMs - root.waitedMs))
      : params.queueTimeout;
    const baseKey = RelayConcurrencyService.getConcurrencyKey(userId, scope);
    const ownerToken = `${userId}:${randomUUID()}`;
    const ttlMs = slotTtlSeconds * 1000;
    let result: AIRequestLogCapacityResult = "backend-unavailable";
    let active: number | null = null;
    let ticket: number | null = null;
    let queuedAt: number | undefined;
    let policyWaitStartedAt: number | undefined;
    const unavailable = () =>
      new LockBackendUnavailableError("Relay concurrency coordination backend unavailable", undefined, {
        messageKey: "relayProxy.concurrencyBackendUnavailable",
      });
    const lease = (slotKey: string): RelayConcurrencyLease => ({
      key: baseKey,
      baseKey,
      slotKey,
      scope,
      source: "redis",
      ownerToken,
      ttlMs,
      ttlSeconds: slotTtlSeconds,
    });
    try {
      if (signal?.aborted) throw aiAbortError();
      // Semaphore operations enforce the circuit and allow a recovery probe after its cooldown.
      if (!enableQueue) {
        const slotKey = await this.redis.acquireSemaphoreSlot(baseKey, maxConcurrency, ownerToken, ttlMs);
        if (slotKey === null) throw unavailable();
        if (slotKey === false) {
          result = "limit-exceeded";
          active = maxConcurrency;
          throw new TooManyRequestsError("Too many concurrent requests to upstream", undefined, undefined, {
            messageKey: "relayProxy.concurrencyLimitExceeded",
          });
        }
        if (signal?.aborted) {
          await this.redis.deleteIfValueMatches(slotKey, ownerToken);
          throw aiAbortError();
        }
        result = "admitted";
        return lease(slotKey);
      }

      const waiterTtlMs = Math.max(queueTimeout + 1000, ttlMs);
      ticket = await this.redis.reserveSemaphoreQueueTicket(baseKey, ownerToken, waiterTtlMs);
      if (ticket === null) throw unavailable();
      queuedAt = performance.now();
      policyWaitStartedAt = Date.now();
      const deadline = policyWaitStartedAt + queueTimeout;
      let waitLogged = false;
      while (true) {
        if (signal?.aborted) throw aiAbortError();
        const slotKey = await this.redis.tryAcquireQueuedSemaphoreSlot(
          baseKey,
          maxConcurrency,
          ownerToken,
          ttlMs,
          ticket,
        );
        if (slotKey === null) throw unavailable();
        if (slotKey !== "wait" && slotKey !== "stale") {
          if (signal?.aborted) {
            await this.redis.deleteIfValueMatches(slotKey, ownerToken);
            throw aiAbortError();
          }
          const waitTime = Math.round(performance.now() - queuedAt);
          if (waitTime > 1000)
            logger.info("Concurrency slot acquired after waiting", {
              userId,
              scope,
              waitTimeMs: waitTime,
              maxConcurrency,
            });
          result = "admitted";
          return lease(slotKey);
        }
        if (slotKey === "stale" || Date.now() >= deadline) {
          result = "queue-timeout";
          logger.warn("Request queue timeout", {
            userId,
            scope,
            waitTimeMs: Math.round(performance.now() - queuedAt),
            maxConcurrency,
          });
          throw new TooManyRequestsError("Request queue timeout waiting for upstream slot", undefined, undefined, {
            messageKey: "relayProxy.queueTimeout",
          });
        }
        if (!waitLogged) {
          logger.info("Request queued - waiting for concurrency slot", {
            userId,
            scope,
            maxConcurrency,
            queueTimeoutMs: queueTimeout,
          });
          waitLogged = true;
        }
        await delay(100, undefined, { signal });
      }
    } catch (error) {
      if ((error as Error)?.name === "AbortError") result = "aborted";
      throw error;
    } finally {
      const waitMs = queuedAt === undefined ? 0 : Math.round(performance.now() - queuedAt);
      if (root && policyWaitStartedAt !== undefined) root.waitedMs += Date.now() - policyWaitStartedAt;
      if (ticket !== null && result !== "admitted") {
        if (observe && result === "queue-timeout") {
          // Reuse the cancellation EVAL: never issue a second Redis request to measure occupancy.
          active = await this.redis
            .cancelSemaphoreQueueTicket(baseKey, ticket, ownerToken, maxConcurrency)
            .catch(() => null);
        } else {
          await this.redis.cancelSemaphoreQueueTicket(baseKey, ticket, ownerToken).catch(() => null);
        }
      }
      observe?.({
        scope: scope === "image" ? "relay-images" : "relay-user",
        result,
        active,
        limit: maxConcurrency,
        waitMs,
        timeoutMs: enableQueue ? queueTimeout : 0,
      });
    }
  }

  async release(lease: RelayConcurrencyLease): Promise<void> {
    await this.redis.deleteIfValueMatches(lease.slotKey, lease.ownerToken);
  }

  startHeartbeat(lease: RelayConcurrencyLease): () => void {
    if (lease.ttlSeconds <= 1) return () => {};
    const intervalMs = Math.max(1000, Math.floor((lease.ttlSeconds * 1000) / 3));
    let stopped = false;
    let refreshInFlight = false;
    const timer = setInterval(() => {
      if (stopped || refreshInFlight) return;
      refreshInFlight = true;
      void this.redis
        .extendIfValueMatches(lease.slotKey, lease.ownerToken, lease.ttlMs)
        .catch((error) =>
          logger.warn("Failed to refresh relay concurrency lease", {
            key: lease.slotKey,
            baseKey: lease.baseKey,
            scope: lease.scope,
            error,
          }),
        )
        .finally(() => {
          refreshInFlight = false;
        });
    }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  async getStatus(params: GetConcurrencyStatusParams): Promise<any> {
    const { userId, limits } = params;
    const items: Array<{
      key: string;
      userId: string;
      scope: "default" | "image";
      source: "redis";
      activeCount: number;
      ttlSeconds: number | null;
      queueLength: number;
    }> = [];
    if (this.redis.isRedisAvailable()) {
      const patterns = userId
        ? {
            slots: [
              `relay:concurrency:default:${userId}:slot:*`,
              `relay:concurrency:image:${GLOBAL_IMAGE_CONCURRENCY_RESOURCE_ID}:slot:*`,
            ],
            waiters: [
              `relay:concurrency:default:${userId}:queue:waiter:*`,
              `relay:concurrency:image:${GLOBAL_IMAGE_CONCURRENCY_RESOURCE_ID}:queue:waiter:*`,
            ],
          }
        : {
            slots: [
              "relay:concurrency:default:*:slot:*",
              `relay:concurrency:image:${GLOBAL_IMAGE_CONCURRENCY_RESOURCE_ID}:slot:*`,
            ],
            waiters: [
              "relay:concurrency:default:*:queue:waiter:*",
              `relay:concurrency:image:${GLOBAL_IMAGE_CONCURRENCY_RESOURCE_ID}:queue:waiter:*`,
            ],
          };
      const aggregates = new Map<string, (typeof items)[number]>();
      const parse = (key: string) => {
        const match = key.match(
          /^(relay:concurrency:(default|image):(.+?))(?::(slot:\d+|queue:waiter:\d+|queue:tail|queue:serving))?$/,
        );
        if (!match) return null;
        const scope = match[2] as "default" | "image";
        const resourceId = match[3];
        return {
          baseKey: match[1],
          scope,
          userId:
            scope === "image" && resourceId === GLOBAL_IMAGE_CONCURRENCY_RESOURCE_ID
              ? GLOBAL_CONCURRENCY_STATUS_USER_ID
              : resourceId,
          kind: match[4]?.startsWith("slot:") ? "slot" : match[4]?.startsWith("queue:waiter:") ? "waiter" : "meta",
        } as const;
      };
      for (const keyPattern of patterns.slots)
        for (const key of await this.redis.getKeysByPattern(keyPattern, 500)) {
          const parsed = parse(key);
          if (!parsed || parsed.kind !== "slot") continue;
          const ttl = await this.redis.ttl(key);
          const entry = aggregates.get(parsed.baseKey) ?? {
            key: parsed.baseKey,
            userId: parsed.userId,
            scope: parsed.scope,
            source: "redis" as const,
            activeCount: 0,
            ttlSeconds: null,
            queueLength: 0,
          };
          entry.activeCount += 1;
          if (typeof ttl === "number" && ttl >= 0)
            entry.ttlSeconds = entry.ttlSeconds == null ? ttl : Math.min(entry.ttlSeconds, ttl);
          aggregates.set(parsed.baseKey, entry);
        }
      for (const keyPattern of patterns.waiters)
        for (const key of await this.redis.getKeysByPattern(keyPattern, 500)) {
          const parsed = parse(key);
          if (!parsed || parsed.kind !== "waiter") continue;
          const entry = aggregates.get(parsed.baseKey) ?? {
            key: parsed.baseKey,
            userId: parsed.userId,
            scope: parsed.scope,
            source: "redis" as const,
            activeCount: 0,
            ttlSeconds: null,
            queueLength: 0,
          };
          entry.queueLength += 1;
          aggregates.set(parsed.baseKey, entry);
        }
      items.push(...aggregates.values());
    }
    items.sort((a, b) => a.userId.localeCompare(b.userId) || a.scope.localeCompare(b.scope));
    const totals = items.reduce(
      (acc, item) => {
        acc.activeCount += item.activeCount;
        acc.queuedCount += item.queueLength;
        if (item.scope === "image") acc.imageScopeActiveCount += item.activeCount;
        else acc.defaultScopeActiveCount += item.activeCount;
        if (item.userId !== GLOBAL_CONCURRENCY_STATUS_USER_ID) acc.userIds.add(item.userId);
        return acc;
      },
      {
        activeCount: 0,
        defaultScopeActiveCount: 0,
        imageScopeActiveCount: 0,
        queuedCount: 0,
        userIds: new Set<string>(),
      },
    );
    return {
      redisAvailable: this.redis.isRedisAvailable(),
      userId,
      limits,
      totals: {
        activeCount: totals.activeCount,
        defaultScopeActiveCount: totals.defaultScopeActiveCount,
        imageScopeActiveCount: totals.imageScopeActiveCount,
        queuedCount: totals.queuedCount,
        userCount: totals.userIds.size,
      },
      items,
    };
  }
}
