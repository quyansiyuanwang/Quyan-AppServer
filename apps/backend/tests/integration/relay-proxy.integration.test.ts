import http from "node:http";
import { once } from "node:events";
import { env } from "@/config/env";
import { AIResourceConfigService } from "@/services/infrastructure/ai-resource-config.service";
import { CONFIG_KEYS } from "@/constant/config-keys";
import { RelayTokenRepository } from "@/store/relay/relay-token.repository";
import { RelayUsageRepository } from "@/store/relay/relay-usage.repository";
import { RelayProxyRepository } from "@/store/relay/relay-proxy.repository";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import { toCanonicalCredential } from "@quyan/shared";
import { JWTAccessIns } from "@/util/auth";
import { Permission } from "@/constant/permission";
import { createApp, setupService } from "../../src/app";
import { ChinaHolidayCalendarService } from "@/services/relay/china-holiday-calendar.service";
import { RelayChannelProbeService } from "@/services/relay/relay-channel-probe.service";
import { RelayChannelProviderSettlementSchedulerService } from "@/services/relay/relay-channel-provider-settlement-scheduler.service";
import { DataLifecycleSchedulerService } from "@/services/system/data-lifecycle-scheduler.service";
import { prisma } from "../../src/config/database";
import { hashPassword } from "../../src/util/crypto";
import {
  createRelayAIMockPlugin,
  RelayAIMockPlugin,
  type RelayAIMockRequestContext,
} from "../util/relay-ai-mock-plugin";
import { ConsumptionStatsRepository } from "../../src/store/system/consumption-stats.repository";

const RELAY_LOG_PERSISTENCE_TEST_TIMEOUT_MS = 15000;

describe("中转 AI 集成测试（插件化模拟上游）", () => {
  let app: Express;
  let relayAIMockPlugin: RelayAIMockPlugin | null = null;
  const observedUpstreamRequests: RelayAIMockRequestContext[] = [];
  const apiLogRequestIds: string[] = [];
  const compositeTokenIds: string[] = [];

  let testGroupId = "";
  let testUserId = "";
  let openaiRelayChannelId = "";
  let openaiRelayTokenId = "";
  let openaiRelayTokenValue = "";
  let openaiFailoverPrimaryChannelId = "";
  let openaiFailoverSecondaryChannelId = "";
  let openaiFailoverTokenId = "";
  let openaiFailoverTokenValue = "";

  let anthropicRelayChannelId = "";
  let anthropicRelayTokenId = "";
  let anthropicRelayTokenValue = "";

  let geminiRelayChannelId = "";
  let geminiRelayTokenId = "";
  let geminiRelayTokenValue = "";

  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const shortSuffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 100)}`;
  const openaiRelayModel = `test-relay-openai-${suffix}`;
  const openaiRelayModelId = `test-relay-openai-id-${suffix}`;
  const anthropicRelayModel = `test-relay-anthropic-${suffix}`;
  const anthropicRelayModelId = `test-relay-anthropic-id-${suffix}`;
  const geminiRelayModel = `test-relay-gemini-${suffix}`;
  const geminiRelayModelId = `test-relay-gemini-id-${suffix}`;
  const testGroupUsername = `trg_${shortSuffix}`;
  const testUsername = `tru_${shortSuffix}`;

  const waitForUsageCount = async (tokenId: string, expectedCount: number): Promise<void> => {
    for (let i = 0; i < 20; i += 1) {
      const count = await prisma.relayUsage.count({ where: { relayTokenId: tokenId } });
      if (count >= expectedCount) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const getAudit = async (tokenId: string, bodyKeyword: string, after?: Date) => {
    for (let i = 0; i < 50; i++) {
      const logs = await prisma.aIRequestLog.findMany({
        where: { relayTokenId: tokenId },
        orderBy: { createTime: "desc" },
        take: 20,
      });
      const row = logs.find(
        (log) =>
          (after ? log.createTime >= after : JSON.stringify(log.requestBody).includes(bodyKeyword)) &&
          log.outcome !== "pending",
      );
      if (row) return row;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Controlled-upstream AI audit fixture was not persisted");
  };

  const getLatestUsage = async (tokenId: string, expectedCount: number) => {
    await waitForUsageCount(tokenId, expectedCount);
    const records = await prisma.relayUsage.findMany({
      where: { relayTokenId: tokenId },
      orderBy: { createTime: "asc" },
    });

    expect(records.length).toBe(expectedCount);
    return records[records.length - 1];
  };

  it("authenticates the canonical alias of a legacy relay token across quota and both chat paths", async () => {
    const canonical = toCanonicalCredential(openaiRelayTokenValue, "relayToken");
    const priorUsage = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
    const priorCharges = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    for (const stream of [false, true]) {
      const result = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${canonical}`)
        .send({ model: openaiRelayModelId, stream, messages: [{ role: "user", content: "prefix-fixture" }] });
      expect(result.status).toBe(200);
      if (stream) expect(result.headers["content-type"]).toContain("text/event-stream");
    }
    const usage = await getLatestUsage(openaiRelayTokenId, priorUsage + 2);
    const charge = await getLatestBalanceTransaction(testUserId, priorCharges + 2);
    expect(charge).toMatchObject({ relatedId: usage?.id, userId: testUserId, type: "api_usage" });

    for (const path of ["/relay/proxy/v2/usage", "/v2/relay/tokens/current/quota-summary"]) {
      const canonicalQuota = await request(app).get(path).set("Authorization", `Bearer ${canonical}`);
      const legacyQuota = await request(app).get(path).set("Authorization", `Bearer ${openaiRelayTokenValue}`);
      expect(canonicalQuota.status).toBe(200);
      expect(legacyQuota.status).toBe(200);
      expect(canonicalQuota.body.data.allTimeSummary).toMatchObject({ requestCount: priorUsage + 2 });
      expect(canonicalQuota.body.data).toEqual(legacyQuota.body.data);
    }
  });

  it("relay node shares tokens, usage and charges with the relay-only app, without exposing management routes", async () => {
    const originalRole = env.runtime.nodeRole;
    let relayApp: Express;
    try {
      env.runtime.nodeRole = "relay";
      relayApp = createApp();
    } finally {
      env.runtime.nodeRole = originalRole;
    }

    for (const pathname of [
      "/docs",
      "/docs/openapi.json",
      "/v1/auth/login",
      "/v1/system/server-log-files",
      "/v2/relay/tokens/current/quota-summary",
      "/relay/proxy-other/v1/models",
    ]) {
      expect((await request(relayApp).get(pathname)).status).toBe(404);
    }
    expect((await request(relayApp).post("/v1/auth/login").send({})).status).toBe(404);
    expect((await request(app).get("/docs/openapi.json")).status).toBe(401); // The existing primary OpenAPI endpoint still authenticates.

    const existingUsage = new Set(
      (await prisma.relayUsage.findMany({ where: { relayTokenId: openaiRelayTokenId }, select: { id: true } })).map(
        ({ id }) => id,
      ),
    );
    const beforeUsage = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
    const beforeCharges = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const authorization = `Bearer ${openaiRelayTokenValue}`;
    for (const [entry, stream] of [
      [app, false],
      [relayApp, true],
    ] as const) {
      const response = await request(entry)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", authorization)
        .send({ model: openaiRelayModelId, stream, messages: [{ role: "user", content: "relay-node fixture" }] });
      expect(response.status).toBe(200);
      if (stream) {
        expect(response.headers["content-type"]).toContain("text/event-stream");
        expect(response.text).toContain("[DONE]");
      }
    }
    await getLatestUsage(openaiRelayTokenId, beforeUsage + 2);
    await getLatestBalanceTransaction(testUserId, beforeCharges + 2);
    const usage = await prisma.relayUsage.findMany({
      where: { relayTokenId: openaiRelayTokenId, id: { notIn: [...existingUsage] } },
    });
    expect(usage.map(({ isStreaming }) => isStreaming).sort()).toEqual([false, true]);
    const charges = await prisma.balanceTransaction.findMany({
      where: { userId: testUserId, type: "api_usage", relatedId: { in: usage.map(({ id }) => id) } },
    });
    expect(charges.map(({ relatedId }) => relatedId).sort()).toEqual(usage.map(({ id }) => id).sort());
    for (const entry of [app, relayApp]) {
      const quota = await request(entry).get("/relay/proxy/v2/usage").set("Authorization", authorization);
      expect(quota.status).toBe(200);
      expect(quota.body.data.allTimeSummary.requestCount).toBe(beforeUsage + 2);
    }
  });

  it("rechecks revoked proxy credentials before listing models or contacting the upstream", async () => {
    const authorization = `Bearer ${openaiRelayTokenValue}`;
    const models = () => request(app).get("/relay/proxy/v1/models").set("Authorization", authorization);
    expect((await models()).status).toBe(200);
    const before = observedUpstreamRequests.length;
    await prisma.relayToken.update({ where: { id: openaiRelayTokenId }, data: { status: 0 } });
    try {
      expect((await models()).status).toBe(404);
      for (const stream of [false, true]) {
        const response = await request(app)
          .post("/relay/proxy/v1/chat/completions")
          .set("Authorization", authorization)
          .send({ model: openaiRelayModelId, stream, messages: [{ role: "user", content: "revoked fixture" }] });
        expect(response.status).toBe(404);
      }
      expect(observedUpstreamRequests).toHaveLength(before);
    } finally {
      await prisma.relayToken.update({ where: { id: openaiRelayTokenId }, data: { status: 1 } });
    }
  });

  it("relay node starts required calendar refresh but not primary-only schedulers", async () => {
    const originalRole = env.runtime.nodeRole;
    const calendarStart = vi.spyOn(ChinaHolidayCalendarService.prototype, "start").mockImplementation(() => {});
    const calendarStop = vi.spyOn(ChinaHolidayCalendarService.prototype, "stop").mockResolvedValue(undefined);
    const primaryStarts = [
      vi.spyOn(RelayChannelProbeService.prototype, "start").mockImplementation(() => {}),
      vi.spyOn(RelayChannelProviderSettlementSchedulerService.prototype, "start").mockImplementation(() => {}),
      vi.spyOn(DataLifecycleSchedulerService.prototype, "start").mockImplementation(() => {}),
    ];
    try {
      env.runtime.nodeRole = "relay";
      const stop = setupService();
      await stop();
      expect(calendarStart).toHaveBeenCalledOnce();
      expect(calendarStop).toHaveBeenCalledOnce();
      for (const start of primaryStarts) expect(start).not.toHaveBeenCalled();
    } finally {
      env.runtime.nodeRole = originalRole;
      for (const spy of [calendarStart, calendarStop, ...primaryStarts]) spy.mockRestore();
    }
  });

  it("relay node does not persist Gemini query or credential headers in generic API logs", async () => {
    const response = await request(app)
      .post(
        "/relay/proxy/v1beta/models/credential-log-fixture:generateContent?key=fixture-query-token&other=fixture-query-data",
      )
      .set("x-goog-api-key", "fixture-header-token")
      .set("Referer", "https://relay.example.test/?key=fixture-referer-token")
      .send({ contents: [] });
    expect(response.status).toBeGreaterThanOrEqual(400);
    const requestId = String(response.headers["x-request-id"]);
    apiLogRequestIds.push(requestId);
    const log = await getApiLogByRequestId(requestId);
    expect(log).not.toBeNull();
    expect(log?.queryParams).toBeNull();
    expect(JSON.stringify(log)).not.toMatch(/fixture-(?:header-token|query-token|query-data|referer-token)/);
  });

  const getLatestBalanceTransaction = async (userId: string, expectedCount: number) => {
    for (let i = 0; i < 20; i += 1) {
      const count = await prisma.balanceTransaction.count({ where: { userId } });
      if (count >= expectedCount) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const records = await prisma.balanceTransaction.findMany({
      where: { userId },
      orderBy: { createTime: "asc" },
    });

    expect(records.length).toBe(expectedCount);
    return records[records.length - 1];
  };

  const getApiLogByRequestId = async (requestId: string) => {
    for (let i = 0; i < 60; i += 1) {
      const log = await prisma.aPILog.findUnique({ where: { requestID: requestId } });
      if (log) return log;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return null;
  };

  beforeAll(async () => {
    app = createApp();

    relayAIMockPlugin = createRelayAIMockPlugin({
      defaultModel: openaiRelayModelId,
      contentPrefix: "模拟AI输出-",
      onRequest: (ctx) => {
        observedUpstreamRequests.push(ctx);
      },
    });
    await relayAIMockPlugin.start();

    testGroupId = (
      await prisma.group.create({
        data: {
          username: testGroupUsername,
          name: "中转集成测试组",
          level: 1,
          permissions: JSON.stringify([]),
        },
      })
    ).id;

    testUserId = (
      await prisma.user.create({
        data: {
          username: testUsername,
          password: hashPassword("test_password"),
          name: "中转集成测试用户",
          email: `relay_${suffix}@test.com`,
          groupId: testGroupId,
          permissionAdds: [],
          permissionRemoves: [],
        },
      })
    ).id;

    await prisma.balanceAccount.create({
      data: {
        userId: testUserId,
        balance: 100,
        totalRecharged: 100,
        totalUsed: 0,
      },
    });

    openaiRelayChannelId = (
      await prisma.relayChannel.create({
        data: {
          name: `test_relay_openai_channel_${suffix}`,
          openaiUpstreamUrl: relayAIMockPlugin.baseUrl,
          openaiUpstreamApiKey: "test-openai-key",
          routingConfig: { forwardedRequestHeaders: ["x-stainless-retry-count"] },
          allowedFormats: "openai-chat-completions,openai-responses",
          multiplier: 1,
        },
      })
    ).id;

    openaiFailoverPrimaryChannelId = (
      await prisma.relayChannel.create({
        data: {
          name: `test_relay_openai_failover_primary_${suffix}`,
          openaiUpstreamUrl: relayAIMockPlugin.baseUrl,
          openaiUpstreamApiKey: "test-openai-failover-primary-key",
          allowedFormats: "openai-chat-completions,openai-responses",
          multiplier: 1,
        },
      })
    ).id;

    openaiFailoverSecondaryChannelId = (
      await prisma.relayChannel.create({
        data: {
          name: `test_relay_openai_failover_secondary_${suffix}`,
          openaiUpstreamUrl: relayAIMockPlugin.baseUrl,
          openaiUpstreamApiKey: "test-openai-failover-secondary-key",
          allowedFormats: "openai-chat-completions,openai-responses",
          multiplier: 1,
        },
      })
    ).id;

    anthropicRelayChannelId = (
      await prisma.relayChannel.create({
        data: {
          name: `test_relay_anthropic_channel_${suffix}`,
          anthropicUpstreamUrl: relayAIMockPlugin.baseUrl,
          anthropicUpstreamApiKey: "test-anthropic-key",
          allowedFormats: "anthropic",
          multiplier: 1,
        },
      })
    ).id;

    geminiRelayChannelId = (
      await prisma.relayChannel.create({
        data: {
          name: `test_relay_gemini_channel_${suffix}`,
          geminiUpstreamUrl: relayAIMockPlugin.baseUrl,
          geminiUpstreamApiKey: "test-gemini-key",
          allowedFormats: "gemini",
          multiplier: 1,
        },
      })
    ).id;

    openaiRelayTokenValue = `rlt_${randomUUID().replace(/-/g, "")}`;
    openaiRelayTokenId = (
      await prisma.relayToken.create({
        data: {
          userId: testUserId,
          name: `test_relay_openai_token_${suffix}`,
          token: openaiRelayTokenValue,
          channelId: openaiRelayChannelId,
        },
      })
    ).id;

    openaiFailoverTokenValue = `rlt_${randomUUID().replace(/-/g, "")}`;
    openaiFailoverTokenId = (
      await prisma.relayToken.create({
        data: {
          userId: testUserId,
          name: `test_relay_openai_failover_token_${suffix}`,
          token: openaiFailoverTokenValue,
          channelId: openaiFailoverPrimaryChannelId,
          failoverConfig: {
            create: { enabled: true, maxRetries: 1, retryStatusCodes: ["5xx"] },
          },
          channelConfigs: {
            create: [
              { channelId: openaiFailoverPrimaryChannelId, priority: 0 },
              { channelId: openaiFailoverSecondaryChannelId, priority: 1 },
            ],
          },
        },
      })
    ).id;

    anthropicRelayTokenValue = `rlt_${randomUUID().replace(/-/g, "")}`;
    anthropicRelayTokenId = (
      await prisma.relayToken.create({
        data: {
          userId: testUserId,
          name: `test_relay_anthropic_token_${suffix}`,
          token: anthropicRelayTokenValue,
          channelId: anthropicRelayChannelId,
        },
      })
    ).id;

    geminiRelayTokenValue = `rlt_${randomUUID().replace(/-/g, "")}`;
    geminiRelayTokenId = (
      await prisma.relayToken.create({
        data: {
          userId: testUserId,
          name: `test_relay_gemini_token_${suffix}`,
          token: geminiRelayTokenValue,
          channelId: geminiRelayChannelId,
        },
      })
    ).id;

    await prisma.modelPricing.create({
      data: {
        model: openaiRelayModel,
        provider: openaiRelayModelId,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "openai-chat-completions,openai-responses",
        status: 1,
      },
    });

    await prisma.modelPricing.create({
      data: {
        model: anthropicRelayModel,
        provider: anthropicRelayModelId,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "anthropic",
        status: 1,
      },
    });

    await prisma.modelPricing.create({
      data: {
        model: geminiRelayModel,
        provider: geminiRelayModelId,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "gemini",
        status: 1,
      },
    });
  });

  afterAll(async () => {
    if (relayAIMockPlugin) await relayAIMockPlugin.stop();

    if (apiLogRequestIds.length > 0)
      await prisma.aPILog.deleteMany({
        where: { requestID: { in: apiLogRequestIds } },
      });

    const relayTokenIds = [
      ...compositeTokenIds,
      openaiRelayTokenId,
      openaiFailoverTokenId,
      anthropicRelayTokenId,
      geminiRelayTokenId,
    ].filter((id) => Boolean(id));
    const relayChannelIds = [
      openaiRelayChannelId,
      openaiFailoverPrimaryChannelId,
      openaiFailoverSecondaryChannelId,
      anthropicRelayChannelId,
      geminiRelayChannelId,
    ].filter((id) => Boolean(id));

    if (relayTokenIds.length > 0)
      await prisma.relayUsage.deleteMany({ where: { relayTokenId: { in: relayTokenIds } } });
    if (relayTokenIds.length > 0)
      await prisma.relayChannelSwitchLog.deleteMany({ where: { relayTokenId: { in: relayTokenIds } } });
    if (relayTokenIds.length > 0)
      await prisma.relayTokenChannelConfig.deleteMany({ where: { relayTokenId: { in: relayTokenIds } } });
    if (relayTokenIds.length > 0)
      await prisma.relayTokenFailoverConfig.deleteMany({ where: { relayTokenId: { in: relayTokenIds } } });
    if (relayTokenIds.length > 0)
      await prisma.relayTokenMemberConfig.deleteMany({ where: { parentTokenId: { in: relayTokenIds } } });
    if (relayTokenIds.length > 0) await prisma.relayToken.deleteMany({ where: { id: { in: relayTokenIds } } });
    if (relayChannelIds.length > 0) await prisma.relayChannel.deleteMany({ where: { id: { in: relayChannelIds } } });

    await prisma.modelPricing.deleteMany({
      where: {
        model: {
          in: [openaiRelayModel, anthropicRelayModel, geminiRelayModel],
        },
      },
    });

    if (testUserId) await prisma.balanceTransaction.deleteMany({ where: { userId: testUserId } });
    if (testUserId) await prisma.balanceAccount.deleteMany({ where: { userId: testUserId } });
    if (testUserId) await prisma.user.deleteMany({ where: { id: testUserId } });
    if (testGroupId) await prisma.group.deleteMany({ where: { id: testGroupId } });
  });

  it.each([
    { path: "chat/completions", stream: false },
    { path: "chat/completions", stream: true },
    { path: "responses", stream: false },
    { path: "responses", stream: true },
  ])("forwards OpenAI request headers to the physical upstream ($path, stream=$stream)", async ({ path, stream }) => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
    const clientId = `headers-${path}-${stream}`;
    const response = await request(app)
      .post(`/relay/proxy/v1/${path}`)
      .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
      .set("X-Api-Key", "caller-header-fixture")
      .set("X-Goog-Api-Key", "caller-header-fixture")
      .set("OpenAI-Beta", "responses=fixture")
      .set("OpenAI-Project", "proj-fixture")
      .set("X-Opencode-Session", "session-fixture")
      .set("X-Stainless-Retry-Count", "2")
      .set("X-Unlisted-Custom", "must-not-leak")
      .set("X-Client-Request-Id", clientId)
      .set("Idempotency-Key", clientId)
      .set("Cookie", "session=fixture")
      .set("X-Internal-Control", "must-not-leak")
      .send({
        model: openaiRelayModelId,
        ...(path === "responses"
          ? { input: "request header fixture" }
          : { messages: [{ role: "user", content: "request header fixture" }] }),
        stream,
      });
    expect(response.status).toBe(200);
    const upstream = [...observedUpstreamRequests]
      .reverse()
      .find((ctx) => ctx.headers["x-client-request-id"] === clientId);
    expect(upstream?.headers).toMatchObject({
      "openai-beta": "responses=fixture",
      "openai-project": "proj-fixture",
      "x-opencode-session": "session-fixture",
      "x-stainless-retry-count": "2",
      "idempotency-key": clientId,
      authorization: "Bearer test-openai-key",
    });
    for (const name of ["cookie", "x-api-key", "x-goog-api-key", "x-internal-control", "x-unlisted-custom"])
      expect(upstream?.headers).not.toHaveProperty(name);
    await getLatestUsage(openaiRelayTokenId, beforeUsageCount + 1);
  });

  it("applies updated request headers without restarting the relay", async () => {
    try {
      for (const names of [["x-sdk-live"], []]) {
        await prisma.relayChannel.update({
          where: { id: openaiRelayChannelId },
          data: { routingConfig: { forwardedRequestHeaders: names } },
        });
        const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
        const clientId = `live-headers-${names.length}`;
        const response = await request(app)
          .post("/relay/proxy/v1/chat/completions")
          .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
          .set("X-Client-Request-Id", clientId)
          .set("X-Opencode-Session", "session-fixture")
          .set("X-Sdk-Live", "live-fixture")
          .send({ model: openaiRelayModelId, messages: [{ role: "user", content: "header fixture" }] });
        expect(response.status).toBe(200);
        const upstream = [...observedUpstreamRequests]
          .reverse()
          .find((ctx) => ctx.headers["x-client-request-id"] === clientId);
        expect(upstream?.headers["x-opencode-session"]).toBe("session-fixture");
        if (names.length) expect(upstream?.headers["x-sdk-live"]).toBe("live-fixture");
        else expect(upstream?.headers).not.toHaveProperty("x-sdk-live");
        await getLatestUsage(openaiRelayTokenId, beforeUsageCount + 1);
      }
    } finally {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { routingConfig: { forwardedRequestHeaders: ["x-stainless-retry-count"] } },
      });
    }
  });

  it("applies system and channel header policies at the physical upstream without restart", async () => {
    const key = CONFIG_KEYS.RELAY.REQUEST_HEADER_POLICY;
    const previous = await prisma.serverConfig.findUnique({ where: { key } });
    const original = await prisma.relayChannel.findUniqueOrThrow({ where: { id: openaiRelayChannelId } });
    try {
      for (const [systemMode, channelMode] of [
        ["whitelist", "inherit"],
        ["blacklist", "inherit"],
        ["blacklist", "whitelist"],
        ["whitelist", "blacklist"],
      ] as const) {
        const policy = JSON.stringify({
          mode: systemMode,
          allowlist: ["x-system-allowed"],
          blocklist: ["x-system-denied", "openai-beta"],
        });
        await prisma.serverConfig.upsert({ where: { key }, create: { key, value: policy }, update: { value: policy } });
        await prisma.relayChannel.update({
          where: { id: openaiRelayChannelId },
          data: {
            routingConfig: {
              requestHeaderMode: channelMode,
              forwardedRequestHeaders: ["x-channel-allowed", "x-system-denied"],
              blockedRequestHeaders: ["x-channel-denied"],
            },
          },
        });
        const clientId = `layered-headers-${systemMode}-${channelMode}`;
        const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
        const response = await request(app)
          .post("/relay/proxy/v1/chat/completions")
          .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
          .set("X-Client-Request-Id", clientId)
          .set("X-System-Allowed", "system-fixture")
          .set("X-Channel-Allowed", "channel-fixture")
          .set("X-System-Denied", "drop")
          .set("X-Channel-Denied", "drop")
          .set("X-Unlisted", "extra-fixture")
          .set("OpenAI-Beta", "drop")
          .set("Cookie", "session=drop")
          .set("X-Internal-Control", "drop")
          .send({ model: openaiRelayModelId, messages: [{ role: "user", content: "layered header fixture" }] });
        expect(response.status).toBe(200);
        const upstream = [...observedUpstreamRequests]
          .reverse()
          .find((ctx) => ctx.headers["x-client-request-id"] === clientId);
        expect(upstream?.headers).toMatchObject({
          "x-system-allowed": "system-fixture",
          "x-channel-allowed": "channel-fixture",
          authorization: "Bearer test-openai-key",
        });
        for (const denied of ["x-system-denied", "x-channel-denied", "openai-beta", "cookie", "x-internal-control"])
          expect(upstream?.headers).not.toHaveProperty(denied);
        const effectiveMode = channelMode === "inherit" ? systemMode : channelMode;
        expect(upstream?.headers["x-unlisted"]).toBe(effectiveMode === "blacklist" ? "extra-fixture" : undefined);
        await getLatestUsage(openaiRelayTokenId, beforeUsageCount + 1);
      }
    } finally {
      if (previous) await prisma.serverConfig.update({ where: { key }, data: { value: previous.value } });
      else await prisma.serverConfig.deleteMany({ where: { key } });
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { routingConfig: original.routingConfig ?? Prisma.DbNull },
      });
    }
  });

  it.each([false, true])("preserves Anthropic request headers at the physical upstream (stream=%s)", async (stream) => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: anthropicRelayTokenId } });
    const clientId = `headers-anthropic-${stream}`;
    const response = await request(app)
      .post("/relay/proxy/v1/messages")
      .set("Authorization", `Bearer ${anthropicRelayTokenValue}`)
      .set("Anthropic-Version", "2099-01-01")
      .set("Anthropic-Beta", "fixture-beta")
      .set("X-Client-Request-Id", clientId)
      .set("Cookie", "session=fixture")
      .send({
        model: anthropicRelayModelId,
        max_tokens: 64,
        messages: [{ role: "user", content: "request header fixture" }],
        stream,
      });
    expect(response.status).toBe(200);
    const upstream = [...observedUpstreamRequests]
      .reverse()
      .find((ctx) => ctx.headers["x-client-request-id"] === clientId);
    expect(upstream?.headers).toMatchObject({
      "anthropic-version": "2099-01-01",
      "anthropic-beta": "fixture-beta",
      "x-api-key": "test-anthropic-key",
    });
    expect(upstream?.headers).not.toHaveProperty("authorization");
    expect(upstream?.headers).not.toHaveProperty("cookie");
    await getLatestUsage(anthropicRelayTokenId, beforeUsageCount + 1);
  });

  it.each([false, true])("preserves Gemini request headers at the physical upstream (stream=%s)", async (stream) => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: geminiRelayTokenId } });
    const clientId = `headers-gemini-${stream}`;
    const operation = stream ? "streamGenerateContent" : "generateContent";
    const response = await request(app)
      .post(`/relay/proxy/v1/models/${geminiRelayModelId}:${operation}`)
      .set("Authorization", `Bearer ${geminiRelayTokenValue}`)
      .set("X-Goog-Api-Key", "caller-header-fixture")
      .set("X-Goog-Api-Client", "test-sdk/1.0")
      .set("X-Client-Request-Id", clientId)
      .set("Cookie", "session=fixture")
      .send({ contents: [{ parts: [{ text: "request header fixture" }] }] });
    expect(response.status).toBe(200);
    const upstream = [...observedUpstreamRequests]
      .reverse()
      .find((ctx) => ctx.headers["x-client-request-id"] === clientId);
    expect(upstream?.headers).toMatchObject({
      "x-goog-api-client": "test-sdk/1.0",
      "x-goog-api-key": "test-gemini-key",
    });
    expect(upstream?.headers).not.toHaveProperty("authorization");
    expect(upstream?.headers).not.toHaveProperty("cookie");
    await getLatestUsage(geminiRelayTokenId, beforeUsageCount + 1);
  });

  it(
    "OpenAI 非流式中转返回模拟输出并记录 usage",
    async () => {
      const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });

      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: openaiRelayModelId,
          messages: [{ role: "user", content: "你好，给一段简单回答" }],
          stream: false,
        });

      expect(relayResponse.status).toBe(200);
      expect(relayResponse.body?.choices?.[0]?.message?.content).toContain("模拟AI输出-");

      const requestId = String(relayResponse.headers["x-request-id"] || "");
      expect(requestId).toBeTruthy();
      apiLogRequestIds.push(requestId);

      const apiLog = await getApiLogByRequestId(requestId);
      expect(apiLog).toBeNull();

      const usage = await getLatestUsage(openaiRelayTokenId, beforeCount + 1);
      expect(usage?.isStreaming).toBe(false);
      expect(usage?.totalTokens ?? 0).toBeGreaterThan(0);
    },
    RELAY_LOG_PERSISTENCE_TEST_TIMEOUT_MS,
  );

  it("OpenAI Responses 非流式中转返回 usage", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });

    const relayResponse = await request(app)
      .post("/relay/proxy/v1/responses")
      .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
      .send({ model: openaiRelayModelId, input: "请简短回复", max_output_tokens: 16 });

    expect(relayResponse.status).toBe(200);
    expect(relayResponse.body?.object).toBe("response");
    expect(relayResponse.body?.usage).toEqual(
      expect.objectContaining({ input_tokens: 12, output_tokens: 9, total_tokens: 21 }),
    );

    const usage = await getLatestUsage(openaiRelayTokenId, beforeCount + 1);
    expect(usage).toEqual(
      expect.objectContaining({ isStreaming: false, requestTokens: 12, responseTokens: 9, totalTokens: 21 }),
    );
  });

  it("relay /v1/usage 返回的 legacy 汇总应包含实际聚合消费金额", async () => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
    const beforeTransactionCount = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const perRequestModel = `test-relay-openai-per-request-${suffix}`;
    const perRequestModelId = `test-relay-openai-per-request-id-${suffix}`;

    await prisma.modelPricing.create({
      data: {
        model: perRequestModel,
        provider: perRequestModelId,
        pricingType: "per-request",
        inputPrice: 0,
        outputPrice: 0,
        fixedPrice: 0.25,
        supportedFormats: "openai-chat-completions,openai-responses",
        status: 1,
      },
    });

    try {
      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: perRequestModelId,
          messages: [{ role: "user", content: "请返回一个用于 usage 汇总验证的回答" }],
          stream: false,
        });

      expect(relayResponse.status).toBe(200);

      const usage = await getLatestUsage(openaiRelayTokenId, beforeUsageCount + 1);
      expect(usage).toBeTruthy();
      expect(usage?.totalTokens ?? 0).toBeGreaterThan(0);

      const latestTransaction = await getLatestBalanceTransaction(testUserId, beforeTransactionCount + 1);
      expect(latestTransaction.type).toBe("api_usage");
      expect(latestTransaction.relatedId).toBe(usage?.id);
      expect(latestTransaction.pricingType).toBe("per-request");
      expect(Number(latestTransaction.fixedPrice)).toBe(0.25);
      expect(Number(latestTransaction.amount)).toBe(-0.25);

      const usageSummaryResponse = await request(app)
        .get("/relay/proxy/v1/usage")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`);

      expect(usageSummaryResponse.status).toBe(200);
      expect(usageSummaryResponse.body.code).toBe(0);
      expect(usageSummaryResponse.body.data).toEqual(
        expect.objectContaining({
          scopedSummary: expect.objectContaining({
            requestCount: expect.any(Number),
            totalTokens: expect.any(Number),
            chargedAmount: expect.any(Number),
            coveredAmount: expect.any(Number),
            totalSpend: expect.any(Number),
          }),
        }),
      );
      expect(usageSummaryResponse.body.data.scopedSummary.requestCount).toBeGreaterThan(0);
      expect(usageSummaryResponse.body.data.scopedSummary.totalTokens).toBeGreaterThan(0);
      expect(usageSummaryResponse.body.data.scopedSummary.chargedAmount).toBeGreaterThan(0);
      expect(usageSummaryResponse.body.data.scopedSummary.totalSpend).toBe(
        Number(
          (
            usageSummaryResponse.body.data.scopedSummary.chargedAmount +
            usageSummaryResponse.body.data.scopedSummary.coveredAmount
          ).toFixed(4),
        ),
      );
    } finally {
      await prisma.modelPricing.deleteMany({ where: { model: perRequestModel } });
    }
  });

  it("OpenAI 非流式上游错误会记录 usage 和 0 元消费流水，但不扣减余额", async () => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
    const beforeTransactionCount = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const balanceBefore = await prisma.balanceAccount.findUniqueOrThrow({ where: { userId: testUserId } });

    relayAIMockPlugin!.useOpenAI(async () => ({
      status: 502,
      body: { error: { message: "forced upstream failure for zero-charge integration" } },
    }));

    try {
      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: openaiRelayModelId,
          messages: [{ role: "user", content: "请返回一个上游错误" }],
          stream: false,
        });

      expect(relayResponse.status).toBe(502);
      expect(String(relayResponse.body?.error?.message || "")).toContain(
        "forced upstream failure for zero-charge integration",
      );

      const usage = await getLatestUsage(openaiRelayTokenId, beforeUsageCount + 1);
      expect(usage?.statusCode).toBe(502);
      expect(usage?.isStreaming).toBe(false);
      expect(usage?.totalTokens).toBe(0);

      const latestTransaction = await getLatestBalanceTransaction(testUserId, beforeTransactionCount + 1);
      expect(latestTransaction.type).toBe("api_usage");
      expect(Number(latestTransaction.amount)).toBe(0);
      expect(Number(latestTransaction.balanceBefore)).toBe(Number(latestTransaction.balanceAfter));
      expect(String(latestTransaction.description || "")).toContain("未扣费");
      expect(latestTransaction.relatedId).toBe(usage?.id);

      const balanceAfter = await prisma.balanceAccount.findUniqueOrThrow({ where: { userId: testUserId } });
      expect(Number(balanceAfter.balance)).toBe(Number(balanceBefore.balance));
      expect(Number(balanceAfter.totalUsed)).toBe(Number(balanceBefore.totalUsed));
    } finally {
      relayAIMockPlugin!.useOpenAI(async (ctx) => ({
        ...(ctx.body.stream === true
          ? relayAIMockPlugin!["buildOpenAIStreamReply"](ctx as any)
          : { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) }),
      }));
    }
  });

  it("OpenAI 请求模型必须使用 provider（模型ID），不接受 model 字段", async () => {
    const strictModel = `test-relay-openai-strict-${suffix}`;
    const strictProvider = `test-relay-provider-${suffix}`;

    await prisma.modelPricing.create({
      data: {
        model: strictModel,
        provider: strictProvider,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "openai-chat-completions,openai-responses",
        status: 1,
      },
    });

    try {
      // Should accept request by provider (model ID)
      const acceptedByProvider = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: strictProvider,
          messages: [{ role: "user", content: "provider should be accepted as model ID" }],
          stream: false,
        });

      expect(acceptedByProvider.status).toBe(200);

      // Should reject request by model name
      const rejectedByModel = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: strictModel,
          messages: [{ role: "user", content: "model name should be rejected" }],
          stream: false,
        });

      expect(rejectedByModel.status).toBe(400);
      expect(String(rejectedByModel.body?.message || "")).toContain("not configured");
    } finally {
      await prisma.modelPricing.deleteMany({ where: { model: strictModel } });
    }
  });

  it("Relay token allow-list 必须按模型ID（provider）匹配", async () => {
    const strictModel = `test-relay-openai-id-only-${suffix}`;
    const strictProvider = `test-relay-provider-id-only-${suffix}`;

    await prisma.modelPricing.create({
      data: {
        model: strictModel,
        provider: strictProvider,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "openai-chat-completions,openai-responses",
        status: 1,
      },
    });

    try {
      // Set token allowlist to model ID (correct behavior)
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: strictProvider },
      });

      // Should accept request by model ID
      const acceptedByModelId = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: strictProvider,
          messages: [{ role: "user", content: "token allow-list should accept model ID" }],
          stream: false,
        });

      expect(acceptedByModelId.status).toBe(200);

      // Set token allowlist to different model ID - should reject
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: "different-model-id" },
      });

      const rejectedByDifferentId = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: strictProvider,
          messages: [{ role: "user", content: "should be rejected" }],
          stream: false,
        });

      expect(rejectedByDifferentId.status).toBe(400);
      // 有意变更：不再回显具体模型名
      expect(String(rejectedByDifferentId.body?.message || "")).toContain(
        "Relay token does not allow the requested model",
      );
    } finally {
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });
      await prisma.modelPricing.deleteMany({ where: { model: strictModel } });
    }
  });

  it("渠道白名单应该使用模型ID（provider）进行匹配", async () => {
    const strictModel = `test-relay-openai-channel-id-${suffix}`;
    const strictProvider = `test-relay-provider-channel-id-${suffix}`;

    await prisma.modelPricing.create({
      data: {
        model: strictModel,
        provider: strictProvider,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "openai-chat-completions,openai-responses",
        status: 1,
      },
    });

    try {
      // Set channel allowlist to model name (not model ID)
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: JSON.stringify([strictModel]) },
      });

      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });

      // Should accept request by model ID
      const acceptedByModelId = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: strictProvider,
          messages: [{ role: "user", content: "channel should accept model ID" }],
          stream: false,
        });

      expect(acceptedByModelId.status).toBe(200);

      // Set channel allowlist to different model ID - should reject
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: JSON.stringify(["different-model-id"]) },
      });

      const rejectedByDifferentId = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: strictProvider,
          messages: [{ role: "user", content: "should be rejected" }],
          stream: false,
        });

      expect(rejectedByDifferentId.status).toBe(400);
      // 有意变更：不再回显具体模型名
      expect(String(rejectedByDifferentId.body?.message || "")).toContain(
        "Channel does not support the requested model",
      );
    } finally {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: null },
      });
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });
      await prisma.modelPricing.deleteMany({ where: { model: strictModel } });
    }
  });

  it("OpenAI models 列表不会因未限制渠道而暴露全局定价模型", async () => {
    const extraOpenAIModel = `test-relay-openai-list-${suffix}`;
    const extraOpenAIModelId = `test-relay-openai-list-id-${suffix}`;

    await prisma.modelPricing.create({
      data: {
        model: extraOpenAIModel,
        provider: extraOpenAIModelId,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "openai",
        status: 1,
      },
    });

    try {
      const relayResponse = await request(app)
        .get("/relay/proxy/v1/models")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`);

      expect(relayResponse.status).toBe(200);

      const modelIds = (relayResponse.body?.data || []).map((item: { id: string }) => item.id).sort();
      expect(modelIds).toEqual([]);
      expect(modelIds).not.toContain(anthropicRelayModelId);
      expect(modelIds).not.toContain(geminiRelayModelId);
    } finally {
      await prisma.modelPricing.deleteMany({ where: { model: extraOpenAIModel } });
    }
  });

  it("OpenAI models 列表在 token 白名单为空时仍受渠道白名单约束", async () => {
    const allowedOpenAIModel = `test-relay-openai-allowed-${suffix}`;
    const allowedOpenAIModelId = `test-relay-openai-allowed-id-${suffix}`;
    const blockedOpenAIModel = `test-relay-openai-blocked-${suffix}`;
    const blockedOpenAIModelId = `test-relay-openai-blocked-id-${suffix}`;

    await prisma.modelPricing.createMany({
      data: [
        {
          model: allowedOpenAIModel,
          provider: allowedOpenAIModelId,
          pricingType: "token-based",
          inputPrice: 10,
          outputPrice: 10,
          supportedFormats: "openai-chat-completions,openai-responses",
          status: 1,
        },
        {
          model: blockedOpenAIModel,
          provider: blockedOpenAIModelId,
          pricingType: "token-based",
          inputPrice: 10,
          outputPrice: 10,
          supportedFormats: "openai-chat-completions,openai-responses",
          status: 1,
        },
      ],
    });

    try {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: JSON.stringify([openaiRelayModel, allowedOpenAIModel]) },
      });

      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });

      const relayResponse = await request(app)
        .get("/relay/proxy/v1/models")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`);

      expect(relayResponse.status).toBe(200);

      const modelIds = (relayResponse.body?.data || []).map((item: { id: string }) => item.id).sort();
      expect(modelIds).toEqual([allowedOpenAIModelId, openaiRelayModelId].sort());
      expect(modelIds).not.toContain(blockedOpenAIModelId);
      expect(modelIds).not.toContain(anthropicRelayModelId);
      expect(modelIds).not.toContain(geminiRelayModelId);
    } finally {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: null },
      });
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });
      await prisma.modelPricing.deleteMany({
        where: {
          model: {
            in: [allowedOpenAIModel, blockedOpenAIModel],
          },
        },
      });
    }
  });

  it("OpenAI models 列表会将渠道白名单中的 legacy modelId 归一化为 canonical model name", async () => {
    const strictModel = `test-relay-openai-models-legacy-id-${suffix}`;
    const strictProvider = `test-relay-provider-models-legacy-id-${suffix}`;

    await prisma.modelPricing.create({
      data: {
        model: strictModel,
        provider: strictProvider,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "openai-chat-completions,openai-responses",
        status: 1,
      },
    });

    try {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: JSON.stringify([strictModel]) },
      });

      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });

      const relayResponse = await request(app)
        .get("/relay/proxy/models")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`);

      expect(relayResponse.status).toBe(200);

      const modelIds = (relayResponse.body?.data || []).map((item: { id: string }) => item.id);
      expect(modelIds).toEqual([strictProvider]);
    } finally {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: null },
      });
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });
      await prisma.modelPricing.deleteMany({ where: { model: strictModel } });
    }
  });

  it("OpenAI models 列表会返回可用映射目标对应的原始映射键", async () => {
    const mappedModel = `test-relay-openai-mapped-${suffix}`;
    const mappedModelId = `MiniMax-M3-${suffix}`;

    await prisma.modelPricing.create({
      data: {
        model: mappedModel,
        provider: mappedModelId,
        pricingType: "token-based",
        inputPrice: 10,
        outputPrice: 10,
        supportedFormats: "openai-chat-completions,openai-responses",
        status: 1,
      },
    });

    try {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: {
          allowedModels: JSON.stringify([mappedModelId]),
          modelMapping: {
            "deepseek-flash": mappedModelId,
            "deepseek-*-flash": mappedModelId,
          },
        },
      });
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: mappedModelId, modelMapping: Prisma.DbNull },
      });

      const relayResponse = await request(app)
        .get("/relay/proxy/v1/models")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`);

      expect(relayResponse.status).toBe(200);

      const modelIds = (relayResponse.body?.data || []).map((item: { id: string }) => item.id).sort();
      expect(modelIds).toEqual(["deepseek-flash", "deepseek-*-flash", mappedModelId].sort());
    } finally {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: null, modelMapping: Prisma.DbNull },
      });
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null, modelMapping: Prisma.DbNull },
      });
      await prisma.modelPricing.deleteMany({ where: { model: mappedModel } });
    }
  });

  it("OpenAI models 列表只返回渠道白名单与 token 白名单的交集", async () => {
    const channelOnlyModel = `test-relay-openai-channel-only-${suffix}`;
    const sharedModel = `test-relay-openai-shared-${suffix}`;

    await prisma.modelPricing.createMany({
      data: [
        {
          model: channelOnlyModel,
          pricingType: "token-based",
          inputPrice: 10,
          outputPrice: 10,
          supportedFormats: "openai-chat-completions,openai-responses",
          status: 1,
        },
        {
          model: sharedModel,
          pricingType: "token-based",
          inputPrice: 10,
          outputPrice: 10,
          supportedFormats: "openai-chat-completions,openai-responses",
          status: 1,
        },
      ],
    });

    try {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: JSON.stringify([channelOnlyModel, sharedModel]) },
      });

      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: `${sharedModel},${openaiRelayModel}` },
      });

      const relayResponse = await request(app)
        .get("/relay/proxy/v1/models")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`);

      expect(relayResponse.status).toBe(200);

      const modelIds = (relayResponse.body?.data || []).map((item: { id: string }) => item.id);
      expect(modelIds).toEqual([sharedModel]);
    } finally {
      await prisma.relayChannel.update({
        where: { id: openaiRelayChannelId },
        data: { allowedModels: null },
      });
      await prisma.relayToken.update({
        where: { id: openaiRelayTokenId },
        data: { allowedModels: null },
      });
      await prisma.modelPricing.deleteMany({
        where: {
          model: {
            in: [channelOnlyModel, sharedModel],
          },
        },
      });
    }
  });

  it("Anthropic 和 Gemini only 渠道访问 OpenAI models 列表时返回格式错误", async () => {
    const anthropicResponse = await request(app)
      .get("/relay/proxy/v1/models")
      .set("Authorization", `Bearer ${anthropicRelayTokenValue}`);

    expect(anthropicResponse.status).toBe(400);
    // 有意变更：不再回显格式名
    expect(String(anthropicResponse.body?.message || "")).toContain("Channel does not support the requested format");

    const geminiResponse = await request(app)
      .get("/relay/proxy/v1/models")
      .set("Authorization", `Bearer ${geminiRelayTokenValue}`);

    expect(geminiResponse.status).toBe(400);
    // 有意变更：不再回显格式名
    expect(String(geminiResponse.body?.message || "")).toContain("Channel does not support the requested format");
  });

  it(
    "OpenAI 流式 chat/completions 返回 SSE 并记录 streaming usage",
    async () => {
      const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });

      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: openaiRelayModelId,
          messages: [{ role: "user", content: "请用流式返回" }],
          stream: true,
        });

      expect(relayResponse.status).toBe(200);
      expect(String(relayResponse.headers["content-type"] || "")).toContain("text/event-stream");
      expect(relayResponse.text).toContain("chat.completion.chunk");
      expect(relayResponse.text).toContain("data: [DONE]");

      const requestId = String(relayResponse.headers["x-request-id"] || "");
      expect(requestId).toBeTruthy();
      apiLogRequestIds.push(requestId);

      const apiLog = await getApiLogByRequestId(requestId);
      expect(apiLog).toBeNull();

      const usage = await getLatestUsage(openaiRelayTokenId, beforeCount + 1);
      expect(usage?.isStreaming).toBe(true);
      expect(usage?.totalTokens ?? 0).toBeGreaterThan(0);
    },
    RELAY_LOG_PERSISTENCE_TEST_TIMEOUT_MS,
  );

  it("AI audit metadata/content/search APIs enforce bounded reads and independent attempt permissions", async () => {
    const reader = await prisma.user.create({
      data: {
        username: "audit_reader_" + shortSuffix,
        password: hashPassword("fixture_password"),
        groupId: testGroupId,
        permissionAdds: [Permission.RELAY_AI_REQUEST_LOG_READ],
        permissionRemoves: [],
      },
    });
    const accessToken = JWTAccessIns.generateToken(
      { userId: reader.id, updatedAt: reader.updateTime.toISOString(), status: reader.status },
      3600,
    );
    const row = await prisma.aIRequestLog.create({
      data: {
        requestId: randomUUID(),
        path: "/relay/proxy/v1/messages",
        method: "POST",
        statusCode: 200,
        ipAddress: "127.0.0.1",
        requestBody: {
          messages: [{ role: "user", content: "nested fixture needle" }],
          tools: Array.from({ length: 98 }, (_, i) => ({
            name: "tool-" + i,
            description: "fixture schema ".repeat(500),
          })),
        },
        responseBody: "x".repeat(2 * 1024 * 1024),
        attempts: [
          {
            sequence: 1,
            stage: "upstream",
            success: false,
            statusCode: 503,
            durationMs: 12,
            errorExcerpt: "fixture error",
            errorTruncated: false,
          },
        ],
      },
    });
    const get = (suffix: string) =>
      request(app)
        .get("/v1/relay/ai-request-logs/" + row.id + suffix)
        .set("Authorization", "Bearer " + accessToken);
    try {
      const meta = await get("/metadata");
      expect(meta.status).toBe(200);
      expect(meta.body.data).not.toHaveProperty("requestBody");
      expect(meta.body.data).not.toHaveProperty("responseBody");
      const parsed = await get("/content?view=parsed&side=request");
      expect(parsed.status).toBe(200);
      expect(parsed.body.data.items).toHaveLength(20);
      expect(Buffer.byteLength(JSON.stringify(parsed.body.data))).toBeLessThan(32768);
      const raw = await get("/content?view=raw&side=response");
      expect(raw.status).toBe(200);
      expect(Buffer.byteLength(raw.body.data.items[0].text)).toBe(32768);
      expect(raw.body.data.hasMore).toBe(true);
      const found = await get("/search?keyword=needle&scope=request");
      expect(found.status).toBe(200);
      expect(found.body.data.total).toBe(1);
      expect((await get("/attempts")).status).toBe(403);
      expect((await get("/search?keyword=error&scope=attempts")).status).toBe(403);
      expect((await get("/content?pageSize=101")).status).toBeGreaterThanOrEqual(400);
    } finally {
      await prisma.aIRequestLog.delete({ where: { id: row.id } });
      await prisma.user.delete({ where: { id: reader.id } });
    }
  });

  it("AI audit captures authentication and malformed-body failures before forwarding", async () => {
    const missing = await request(app)
      .post("/relay/proxy/v1/messages")
      .send({
        model: anthropicRelayModelId,
        metadata: { user_id: testUserId },
        messages: [{ role: "user", content: "untrusted fixture" }],
      });
    expect(missing.status).toBeGreaterThanOrEqual(400);
    const malformed = await request(app)
      .post("/relay/proxy/v1/messages")
      .set("Authorization", "Bearer " + anthropicRelayTokenValue)
      .set("Content-Type", "application/json")
      .send('{"model":');
    expect(malformed.status).toBeGreaterThanOrEqual(400);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const rows = await prisma.aIRequestLog.findMany({
      where: { path: "/relay/proxy/v1/messages", userId: null, statusCode: { gte: 400 } },
    });
    expect(
      rows.some(
        (row) => row.bodyOmissionReason === "unknown-identity" && row.requestBody === null && row.outcome === "failed",
      ),
    ).toBe(true);
  });

  it("OpenAI Responses 流式 response.completed 记录 usage", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });

    const relayResponse = await request(app)
      .post("/relay/proxy/v1/responses")
      .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
      .send({ model: openaiRelayModelId, input: "请流式简短回复", max_output_tokens: 16, stream: true });

    expect(relayResponse.status).toBe(200);
    expect(String(relayResponse.headers["content-type"] || "")).toContain("text/event-stream");
    expect(relayResponse.text).toContain("response.completed");
    const audit = await getAudit(openaiRelayTokenId, "请流式简短回复");
    expect(audit).toMatchObject({
      userId: testUserId,
      relayTokenId: openaiRelayTokenId,
      outcome: "success",
      isStreaming: true,
    });

    const usage = await getLatestUsage(openaiRelayTokenId, beforeCount + 1);
    expect(usage).toEqual(
      expect.objectContaining({ isStreaming: true, requestTokens: 12, responseTokens: 9, totalTokens: 21 }),
    );
  });

  it("OpenAI 流式上游错误会记录 usage 和 0 元消费流水，但不扣减余额", async () => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
    const beforeTransactionCount = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const balanceBefore = await prisma.balanceAccount.findUniqueOrThrow({ where: { userId: testUserId } });

    relayAIMockPlugin!.useOpenAI(async (ctx) => {
      if (ctx.body.stream === true)
        return {
          status: 503,
          body: { error: { message: "forced stream upstream failure for zero-charge integration" } },
        };

      return { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) };
    });

    try {
      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
        .send({
          model: openaiRelayModelId,
          messages: [{ role: "user", content: "请流式返回一个上游错误" }],
          stream: true,
        });

      expect(relayResponse.status).toBe(503);
      expect(String(relayResponse.headers["content-type"] || "")).toContain("application/json");
      expect(String(relayResponse.body?.error?.message || "")).toContain(
        "forced stream upstream failure for zero-charge integration",
      );

      const usage = await getLatestUsage(openaiRelayTokenId, beforeUsageCount + 1);
      expect(usage?.statusCode).toBe(503);
      expect(usage?.isStreaming).toBe(true);
      expect(usage?.totalTokens).toBe(0);

      const latestTransaction = await getLatestBalanceTransaction(testUserId, beforeTransactionCount + 1);
      expect(latestTransaction.type).toBe("api_usage");
      expect(Number(latestTransaction.amount)).toBe(0);
      expect(Number(latestTransaction.balanceBefore)).toBe(Number(latestTransaction.balanceAfter));
      expect(String(latestTransaction.description || "")).toContain("未扣费");
      expect(latestTransaction.relatedId).toBe(usage?.id);

      const balanceAfter = await prisma.balanceAccount.findUniqueOrThrow({ where: { userId: testUserId } });
      expect(Number(balanceAfter.balance)).toBe(Number(balanceBefore.balance));
      expect(Number(balanceAfter.totalUsed)).toBe(Number(balanceBefore.totalUsed));
    } finally {
      relayAIMockPlugin!.useOpenAI(async (ctx) => ({
        ...(ctx.body.stream === true
          ? relayAIMockPlugin!["buildOpenAIStreamReply"](ctx as any)
          : { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) }),
      }));
    }
  });

  it("OpenAI 流式 responses 返回 response.completed 并提取 usage", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });

    const relayResponse = await request(app)
      .post("/relay/proxy/v1/responses")
      .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
      .send({
        model: openaiRelayModelId,
        input: "stream responses test",
        stream: true,
      });

    expect(relayResponse.status).toBe(200);
    expect(String(relayResponse.headers["content-type"] || "")).toContain("text/event-stream");
    expect(relayResponse.text).toContain("response.completed");
    expect(relayResponse.text).toContain("data: [DONE]");

    const usage = await getLatestUsage(openaiRelayTokenId, beforeCount + 1);
    expect(usage?.isStreaming).toBe(true);
    expect(usage?.requestTokens ?? 0).toBeGreaterThan(0);
    expect(usage?.responseTokens ?? 0).toBeGreaterThan(0);
  });

  it("OpenAI non-stream requests fail over to the next channel after a 503", async () => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiFailoverTokenId } });
    const beforeSwitchCount = await prisma.relayChannelSwitchLog.count({
      where: { relayTokenId: openaiFailoverTokenId },
    });

    relayAIMockPlugin!.useOpenAI(async (ctx) => {
      if (String(ctx.headers.authorization || "") === "Bearer test-openai-failover-primary-key")
        return { status: 503, body: { error: { message: "primary unavailable for failover test" } } };

      return {
        body: {
          id: "chatcmpl_failover_ok",
          object: "chat.completion",
          model: ctx.model,
          choices: [
            { index: 0, finish_reason: "stop", message: { role: "assistant", content: "secondary-success-response" } },
          ],
          usage: { prompt_tokens: 8, completion_tokens: 6, total_tokens: 14 },
        },
      };
    });

    try {
      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiFailoverTokenValue}`)
        .send({
          model: openaiRelayModelId,
          messages: [{ role: "user", content: "fail over to the next channel" }],
          stream: false,
        });

      expect(relayResponse.status).toBe(200);
      expect(relayResponse.body?.choices?.[0]?.message?.content).toContain("secondary-success-response");
      await waitForUsageCount(openaiFailoverTokenId, beforeUsageCount + 2);
      const usages = await prisma.relayUsage.findMany({
        where: { relayTokenId: openaiFailoverTokenId },
        orderBy: { createTime: "asc" },
      });
      expect(usages).toHaveLength(beforeUsageCount + 2);
      expect(usages.at(-2)?.statusCode).toBe(503);
      expect(usages.at(-1)?.statusCode).toBe(200);

      const switches = await prisma.relayChannelSwitchLog.findMany({
        where: { relayTokenId: openaiFailoverTokenId },
        orderBy: { createTime: "asc" },
      });
      expect(switches).toHaveLength(beforeSwitchCount + 1);
      expect(switches.at(-1)).toEqual(
        expect.objectContaining({
          fromChannelId: openaiFailoverPrimaryChannelId,
          toChannelId: openaiFailoverSecondaryChannelId,
          triggerStatusCode: 503,
        }),
      );
      expect(String(switches.at(-1)?.triggerError || "")).toContain("primary unavailable");
    } finally {
      relayAIMockPlugin!.useOpenAI(async (ctx) => ({
        ...(ctx.body.stream === true
          ? relayAIMockPlugin!["buildOpenAIStreamReply"](ctx as any)
          : { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) }),
      }));
    }
  });

  it("OpenAI streams fail over after a 503 before the first SSE chunk", async () => {
    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiFailoverTokenId } });
    const beforeSwitchCount = await prisma.relayChannelSwitchLog.count({
      where: { relayTokenId: openaiFailoverTokenId },
    });

    relayAIMockPlugin!.useOpenAI(async (ctx) => {
      if (String(ctx.headers.authorization || "") === "Bearer test-openai-failover-primary-key")
        return { status: 503, body: { error: { message: "primary streaming unavailable" } } };
      if (ctx.body.stream === true)
        return {
          streamChunks: [
            `data: ${JSON.stringify({ id: "chatcmpl_stream_ok", object: "chat.completion.chunk", model: ctx.model, choices: [{ index: 0, delta: { role: "assistant", content: "secondary-stream-" }, finish_reason: null }] })}\n\n`,
            `data: ${JSON.stringify({ id: "chatcmpl_stream_ok", object: "chat.completion.chunk", model: ctx.model, choices: [{ index: 0, delta: { content: "success" }, finish_reason: null }] })}\n\n`,
            `data: ${JSON.stringify({ id: "chatcmpl_stream_ok", object: "chat.completion.chunk", model: ctx.model, choices: [], usage: { prompt_tokens: 9, completion_tokens: 7, total_tokens: 16 } })}\n\n`,
            "data: [DONE]\n\n",
          ],
        };
      return { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) };
    });

    try {
      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${openaiFailoverTokenValue}`)
        .send({ model: openaiRelayModelId, messages: [{ role: "user", content: "stream failover" }], stream: true });

      expect(relayResponse.status).toBe(200);
      expect(String(relayResponse.headers["content-type"] || "")).toContain("text/event-stream");
      expect(relayResponse.text).toContain('"content":"secondary-stream-"');
      expect(relayResponse.text).toContain('"content":"success"');
      expect(relayResponse.text).toContain("data: [DONE]");

      const usage = await getLatestUsage(openaiFailoverTokenId, beforeUsageCount + 1);
      expect(usage?.isStreaming).toBe(true);
      expect(usage?.statusCode).toBe(200);
      const switches = await prisma.relayChannelSwitchLog.findMany({
        where: { relayTokenId: openaiFailoverTokenId },
        orderBy: { createTime: "asc" },
      });
      expect(switches).toHaveLength(beforeSwitchCount + 1);
      expect(switches.at(-1)).toEqual(expect.objectContaining({ triggerStatusCode: 503 }));
      expect(String(switches.at(-1)?.triggerError || "")).toContain("primary streaming unavailable");
    } finally {
      relayAIMockPlugin!.useOpenAI(async (ctx) => ({
        ...(ctx.body.stream === true
          ? relayAIMockPlugin!["buildOpenAIStreamReply"](ctx as any)
          : { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) }),
      }));
    }
  });

  it("混池渠道在首个成员返回 503 时会切换到下一个成员并成功完成请求", async () => {
    const pooledPrimaryChannel = await prisma.relayChannel.create({
      data: {
        name: `test_relay_pool_primary_${suffix}`,
        openaiUpstreamUrl: relayAIMockPlugin!.baseUrl,
        openaiUpstreamApiKey: "test-openai-pool-primary-key",
        allowedFormats: "openai",
        multiplier: 1,
      },
    });

    const pooledSecondaryChannel = await prisma.relayChannel.create({
      data: {
        name: `test_relay_pool_secondary_${suffix}`,
        openaiUpstreamUrl: relayAIMockPlugin!.baseUrl,
        openaiUpstreamApiKey: "test-openai-pool-secondary-key",
        allowedFormats: "openai",
        multiplier: 1,
      },
    });

    const pooledChannel = await prisma.relayChannel.create({
      data: {
        name: `test_relay_pool_${suffix}`,
        channelType: "pooled",
        routingStrategy: "priority",
        allowedFormats: "openai",
        routingConfig: {
          maxRetries: 1,
          retryStatusCodes: ["5xx"],
          allowedModelsMode: "all",
        },
        multiplier: 1,
      },
    });

    await prisma.relayChannelMember.createMany({
      data: [
        {
          relayChannelId: pooledChannel.id,
          memberChannelId: pooledPrimaryChannel.id,
          priority: 1,
          weight: 1,
          enabled: true,
        },
        {
          relayChannelId: pooledChannel.id,
          memberChannelId: pooledSecondaryChannel.id,
          priority: 2,
          weight: 1,
          enabled: true,
        },
      ],
    });

    const pooledTokenValue = `rlt_${randomUUID().replace(/-/g, "")}`;
    const pooledToken = await prisma.relayToken.create({
      data: {
        userId: testUserId,
        name: `test_relay_pool_token_${suffix}`,
        token: pooledTokenValue,
        channelId: pooledChannel.id,
      },
    });

    const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: pooledToken.id } });
    relayAIMockPlugin!.useOpenAI(async (ctx) => {
      const authHeader = String(ctx.headers.authorization || "");
      if (authHeader === "Bearer test-openai-pool-primary-key") {
        return {
          status: 503,
          body: { error: { message: "pooled primary unavailable" } },
        };
      }

      return {
        body: {
          id: "chatcmpl_pool_ok",
          object: "chat.completion",
          model: ctx.model,
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: "pooled-secondary-success",
              },
            },
          ],
          usage: {
            prompt_tokens: 7,
            completion_tokens: 5,
            total_tokens: 12,
          },
        },
      };
    });

    try {
      const relayResponse = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", `Bearer ${pooledTokenValue}`)
        .send({
          model: openaiRelayModelId,
          messages: [{ role: "user", content: "请在混池中切换到可用成员" }],
          stream: false,
        });

      expect(relayResponse.status).toBe(200);
      expect(relayResponse.body?.choices?.[0]?.message?.content).toContain("pooled-secondary-success");

      await waitForUsageCount(pooledToken.id, beforeUsageCount + 2);

      const usageRecords = await prisma.relayUsage.findMany({
        where: { relayTokenId: pooledToken.id },
        orderBy: { createTime: "asc" },
      });
      expect(usageRecords.length).toBe(beforeUsageCount + 2);
      expect(usageRecords[usageRecords.length - 2]?.statusCode).toBe(503);
      expect(usageRecords[usageRecords.length - 1]?.statusCode).toBe(200);
    } finally {
      relayAIMockPlugin!.useOpenAI(async (ctx) => ({
        ...(ctx.body.stream === true
          ? relayAIMockPlugin!["buildOpenAIStreamReply"](ctx as any)
          : { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) }),
      }));

      await prisma.relayUsage.deleteMany({ where: { relayTokenId: pooledToken.id } });
      await prisma.relayToken.deleteMany({ where: { id: pooledToken.id } });
      await prisma.relayChannelMember.deleteMany({ where: { relayChannelId: pooledChannel.id } });
      await prisma.relayChannel.deleteMany({
        where: {
          id: {
            in: [pooledChannel.id, pooledPrimaryChannel.id, pooledSecondaryChannel.id],
          },
        },
      });
    }
  });

  it(
    "自动代理池在一次请求中尝试全部成员，并保留最终成员执行记录",
    async () => {
      const primary = await prisma.relayChannel.create({
        data: {
          name: `test_automatic_pool_primary_${suffix}`,
          openaiUpstreamUrl: relayAIMockPlugin!.baseUrl,
          openaiUpstreamApiKey: "test-automatic-pool-primary-key",
          allowedFormats: "openai",
          multiplier: 1,
        },
      });
      const secondary = await prisma.relayChannel.create({
        data: {
          name: `test_automatic_pool_secondary_${suffix}`,
          openaiUpstreamUrl: relayAIMockPlugin!.baseUrl,
          openaiUpstreamApiKey: "test-automatic-pool-secondary-key",
          allowedFormats: "openai",
          multiplier: 1,
        },
      });
      const tertiary = await prisma.relayChannel.create({
        data: {
          name: `test_automatic_pool_tertiary_${suffix}`,
          openaiUpstreamUrl: relayAIMockPlugin!.baseUrl,
          openaiUpstreamApiKey: "test-automatic-pool-tertiary-key",
          allowedFormats: "openai",
          multiplier: 1,
        },
      });
      const automaticPool = await prisma.relayChannel.create({
        data: {
          name: `test_automatic_pool_${suffix}`,
          channelType: "automatic-proxy-pool",
          routingStrategy: "priority",
          allowedFormats: "openai",
          routingConfig: { maxRetries: 0, retryStatusCodes: ["5xx"], allowedModelsMode: "all" },
          multiplier: 1,
        },
      });
      const billingPool = await prisma.relayChannel.create({
        data: {
          name: `test_automatic_pool_billing_${suffix}`,
          channelType: "pooled",
          routingStrategy: "priority",
          allowedFormats: "openai",
          multiplier: 1,
        },
      });
      await prisma.relayChannelMember.createMany({
        data: [
          {
            relayChannelId: automaticPool.id,
            memberChannelId: primary.id,
            priority: 1,
            weight: 1,
            enabled: true,
          },
          {
            relayChannelId: automaticPool.id,
            memberChannelId: secondary.id,
            priority: 2,
            weight: 1,
            enabled: true,
          },
          {
            relayChannelId: automaticPool.id,
            memberChannelId: tertiary.id,
            priority: 3,
            weight: 1,
            enabled: true,
          },
          {
            relayChannelId: billingPool.id,
            memberChannelId: primary.id,
            priority: 1,
            weight: 1,
            enabled: true,
          },
          {
            relayChannelId: billingPool.id,
            memberChannelId: secondary.id,
            priority: 2,
            weight: 1,
            enabled: true,
          },
          {
            relayChannelId: billingPool.id,
            memberChannelId: tertiary.id,
            priority: 3,
            weight: 1,
            enabled: true,
          },
        ],
      });
      const token = await prisma.relayToken.create({
        data: {
          userId: testUserId,
          name: `test_automatic_pool_token_${suffix}`,
          token: `rlt_${randomUUID().replace(/-/g, "")}`,
          routingMode: "automatic-pool",
          automaticProxyPoolChannelId: automaticPool.id,
        },
      });

      const beforeUsageCount = await prisma.relayUsage.count({ where: { relayTokenId: token.id } });
      relayAIMockPlugin!.useOpenAI(async (ctx) => {
        if (String(ctx.headers.authorization || "") === "Bearer test-automatic-pool-primary-key")
          return {
            status: 429,
            body: { error: { message: "Selected model is at capacity. Please try a different model." } },
          };
        if (String(ctx.headers.authorization || "") === "Bearer test-automatic-pool-secondary-key")
          return { status: 503, body: { error: { message: "automatic secondary unavailable" } } };
        return {
          body: {
            id: "chatcmpl_automatic_pool_ok",
            object: "chat.completion",
            model: ctx.model,
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: "automatic-tertiary-success" },
              },
            ],
            usage: { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 },
          },
        };
      });

      try {
        const relayResponse = await request(app)
          .post("/relay/proxy/v1/chat/completions")
          .set("Authorization", `Bearer ${token.token}`)
          .send({
            model: openaiRelayModelId,
            messages: [{ role: "user", content: "自动代理池应选择可用成员" }],
            stream: false,
          });

        expect(relayResponse.status).toBe(200);
        expect(relayResponse.body?.choices?.[0]?.message?.content).toContain("automatic-tertiary-success");

        await waitForUsageCount(token.id, beforeUsageCount + 3);
        const usages = await prisma.relayUsage.findMany({
          where: { relayTokenId: token.id },
          orderBy: { createTime: "asc" },
        });
        const successfulUsage = usages.at(-1)!;
        expect(usages.slice(-3).map((usage) => usage.statusCode)).toEqual([429, 503, 200]);
        expect(successfulUsage).toMatchObject({
          statusCode: 200,
          executionChannelId: tertiary.id,
          displayChannelId: billingPool.id,
          displayChannelName: billingPool.name,
        });
        expect(successfulUsage.displayChannelId).not.toBe(secondary.id);

        const transaction = await prisma.balanceTransaction.findFirstOrThrow({
          where: { relatedId: successfulUsage.id, type: "api_usage" },
        });
        expect(transaction).toMatchObject({
          displayChannelId: billingPool.id,
          displayChannelName: billingPool.name,
        });

        const statsRows = await ConsumptionStatsRepository.getInstance().listUsageRows(
          new Date(successfulUsage.createTime.getTime() - 60_000),
          new Date(successfulUsage.createTime.getTime() + 60_000),
        );
        expect(statsRows).toContainEqual(
          expect.objectContaining({ usageId: successfulUsage.id, channelName: billingPool.name }),
        );

        const switchLogs = await prisma.relayChannelSwitchLog.findMany({
          where: { relayTokenId: token.id },
          orderBy: { createTime: "asc" },
        });
        expect(switchLogs).toHaveLength(2);
        expect(switchLogs.map((log) => [log.fromChannelId, log.toChannelId])).toEqual([
          [primary.id, secondary.id],
          [secondary.id, tertiary.id],
        ]);

        relayAIMockPlugin!.useOpenAI(async () => ({
          status: 503,
          body: { error: { message: "automatic pool unavailable" } },
        }));
        const exhaustedResponse = await request(app)
          .post("/relay/proxy/v1/chat/completions")
          .set("Authorization", `Bearer ${token.token}`)
          .send({
            model: openaiRelayModelId,
            messages: [{ role: "user", content: "自动代理池应在所有成员失败后才返回错误" }],
            stream: false,
          });

        expect(exhaustedResponse.status).toBeGreaterThanOrEqual(400);
        await waitForUsageCount(token.id, beforeUsageCount + 6);
        const exhaustedUsages = await prisma.relayUsage.findMany({
          where: { relayTokenId: token.id },
          orderBy: { createTime: "asc" },
        });
        expect(exhaustedUsages.slice(-3).map((usage) => usage.statusCode)).toEqual([503, 503, 503]);
      } finally {
        relayAIMockPlugin!.useOpenAI(async (ctx) => ({
          ...(ctx.body.stream === true
            ? relayAIMockPlugin!["buildOpenAIStreamReply"](ctx as any)
            : { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) }),
        }));
        const usages = await prisma.relayUsage.findMany({ where: { relayTokenId: token.id }, select: { id: true } });
        await prisma.balanceTransaction.deleteMany({ where: { relatedId: { in: usages.map((usage) => usage.id) } } });
        await prisma.relayUsage.deleteMany({ where: { relayTokenId: token.id } });
        await prisma.relayChannelSwitchLog.deleteMany({ where: { relayTokenId: token.id } });
        await prisma.relayToken.delete({ where: { id: token.id } });
        await prisma.relayChannelMember.deleteMany({
          where: { relayChannelId: { in: [automaticPool.id, billingPool.id] } },
        });
        await prisma.relayChannel.deleteMany({
          where: { id: { in: [automaticPool.id, billingPool.id, primary.id, secondary.id, tertiary.id] } },
        });
      }
    },
    RELAY_LOG_PERSISTENCE_TEST_TIMEOUT_MS,
  );

  it("OpenAI Responses 图生图完整转发多个 input_image", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: openaiRelayTokenId } });
    const imageUrls = [
      "https://example.com/relay-image-one.png",
      "https://example.com/relay-image-two.png",
      "https://example.com/relay-image-three.png",
    ];

    const relayResponse = await request(app)
      .post("/relay/proxy/v1/responses")
      .set("Authorization", `Bearer ${openaiRelayTokenValue}`)
      .send({
        model: openaiRelayModelId,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: "Combine every reference image." },
              ...imageUrls.map((image_url) => ({ type: "input_image", image_url })),
            ],
          },
        ],
        tools: [{ type: "image_generation" }],
      });

    expect(relayResponse.status).toBe(200);
    const upstream = [...observedUpstreamRequests]
      .reverse()
      .find((ctx) => ctx.pathname === "/v1/responses" && JSON.stringify(ctx.body).includes(imageUrls[0]));
    const receivedImages = ((upstream?.body.input as any[])?.[0]?.content || [])
      .filter((item: any) => item.type === "input_image")
      .map((item: any) => item.image_url);
    expect(receivedImages).toEqual(imageUrls);

    const usage = await getLatestUsage(openaiRelayTokenId, beforeCount + 1);
    expect(usage?.totalTokens ?? 0).toBeGreaterThan(0);
  });

  it("Anthropic 图像理解完整转发多个 image block", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: anthropicRelayTokenId } });
    const imageData = ["anthropic-image-one", "anthropic-image-two", "anthropic-image-three"];

    const relayResponse = await request(app)
      .post("/relay/proxy/v1/messages")
      .set("Authorization", `Bearer ${anthropicRelayTokenValue}`)
      .send({
        model: anthropicRelayModelId,
        max_tokens: 64,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Describe all three images." },
              ...imageData.map((data) => ({
                type: "image",
                source: { type: "base64", media_type: "image/png", data },
              })),
            ],
          },
        ],
      });

    expect(relayResponse.status).toBe(200);
    expect(relayResponse.body?.type).toBe("message");
    expect(relayResponse.body?.content?.[0]?.text).toContain("模拟AI输出-");
    const upstream = [...observedUpstreamRequests]
      .reverse()
      .find((ctx) => ctx.pathname === "/v1/messages" && JSON.stringify(ctx.body).includes(imageData[0]));
    const receivedImages = ((upstream?.body.messages as any[])?.[0]?.content || [])
      .filter((item: any) => item.type === "image")
      .map((item: any) => item.source?.data);
    expect(receivedImages).toEqual(imageData);

    const usage = await getLatestUsage(anthropicRelayTokenId, beforeCount + 1);
    expect(usage?.isStreaming).toBe(false);
    expect(usage?.totalTokens ?? 0).toBeGreaterThan(0);
  });

  it("Anthropic 流式 messages 返回 SSE 并记录 streaming usage", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: anthropicRelayTokenId } });

    const relayResponse = await request(app)
      .post("/relay/proxy/v1/messages")
      .set("Authorization", `Bearer ${anthropicRelayTokenValue}`)
      .send({
        model: anthropicRelayModelId,
        max_tokens: 64,
        stream: true,
        messages: [{ role: "user", content: "请流式回复" }],
      });

    expect(relayResponse.status).toBe(200);
    expect(String(relayResponse.headers["content-type"] || "")).toContain("text/event-stream");
    expect(relayResponse.text).toContain("message_start");
    const audit = await getAudit(anthropicRelayTokenId, "请流式回复");
    expect(audit).toMatchObject({
      userId: testUserId,
      username: testUsername,
      relayTokenId: anthropicRelayTokenId,
      authenticationState: "authenticated",
      outcome: "success",
      isStreaming: true,
    });
    expect((audit.attempts as any[]).length).toBeGreaterThan(0);
    expect(relayResponse.text).toContain("data:[DONE]");

    const usage = await getLatestUsage(anthropicRelayTokenId, beforeCount + 1);
    expect(usage?.isStreaming).toBe(true);
    expect(usage).toEqual(
      expect.objectContaining({ requestTokens: 0, responseTokens: 9, totalTokens: 9, cacheReadTokens: 12 }),
    );
  });

  it("Gemini 图像理解完整转发多个 inlineData part", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: geminiRelayTokenId } });
    const imageData = ["gemini-image-one", "gemini-image-two", "gemini-image-three"];

    const relayResponse = await request(app)
      .post(`/relay/proxy/v1/models/${geminiRelayModelId}:generateContent`)
      .set("Authorization", `Bearer ${geminiRelayTokenValue}`)
      .send({
        contents: [
          {
            parts: [
              { text: "Describe all three images." },
              ...imageData.map((data) => ({ inlineData: { mimeType: "image/png", data } })),
            ],
          },
        ],
      });

    expect(relayResponse.status).toBe(200);
    expect(relayResponse.body?.candidates?.[0]?.content?.parts?.[0]?.text).toContain("模拟AI输出-");
    const upstream = [...observedUpstreamRequests]
      .reverse()
      .find((ctx) => ctx.pathname.includes(":generateContent") && JSON.stringify(ctx.body).includes(imageData[0]));
    const receivedImages = ((upstream?.body.contents as any[])?.[0]?.parts || [])
      .filter((item: any) => item.inlineData)
      .map((item: any) => item.inlineData.data);
    expect(receivedImages).toEqual(imageData);

    const usage = await getLatestUsage(geminiRelayTokenId, beforeCount + 1);
    expect(usage?.isStreaming).toBe(false);
    expect(usage?.totalTokens ?? 0).toBeGreaterThan(0);
  });

  it("rejects oversized input with 413 before calling upstream or charging", async () => {
    const upstreamBefore = observedUpstreamRequests.length;
    const chargedBefore = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const response = await request(app)
      .post("/relay/proxy/v1/chat/completions")
      .set("Authorization", "Bearer " + openaiRelayTokenValue)
      .send({
        model: openaiRelayModelId,
        stream: true,
        messages: [{ role: "user", content: "x".repeat(env.runtime.requestSizeLimits.jsonBodyLimitMb * 1024 * 1024) }],
      });
    expect(response.status).toBe(413);
    expect(observedUpstreamRequests).toHaveLength(upstreamBefore);
    expect(await prisma.balanceTransaction.count({ where: { userId: testUserId } })).toBe(chargedBefore);
  });

  it("returns 413 for chunked oversized input without resetting the response or calling upstream", async () => {
    const upstreamBefore = observedUpstreamRequests.length;
    const chargedBefore = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    try {
      const response = await new Promise<{ status?: number; text: string }>((resolve, reject) => {
        const outgoing = http.request(
          {
            hostname: "127.0.0.1",
            port,
            method: "POST",
            path: "/relay/proxy/v1/chat/completions",
            headers: {
              "content-type": "application/json",
              "transfer-encoding": "chunked",
              authorization: "Bearer " + openaiRelayTokenValue,
            },
          },
          (incoming) => {
            let text = "";
            incoming.on("data", (chunk) => {
              text += chunk.toString();
            });
            incoming.on("error", reject);
            incoming.on("end", () => resolve({ status: incoming.statusCode, text }));
          },
        );
        outgoing.on("error", reject);
        const chunk = Buffer.alloc(256 * 1024, 120);
        void (async () => {
          outgoing.write('{"messages":[{"content":"');
          for (
            let bytes = 0;
            bytes <= env.runtime.requestSizeLimits.jsonBodyLimitMb * 1024 * 1024;
            bytes += chunk.length
          )
            if (!outgoing.write(chunk)) await once(outgoing, "drain");
          outgoing.end('"}]}');
        })().catch(reject);
      });
      expect(response.status).toBe(413);
      expect(observedUpstreamRequests).toHaveLength(upstreamBefore);
      expect(await prisma.balanceTransaction.count({ where: { userId: testUserId } })).toBe(chargedBefore);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it.each([false, true])("does not charge local stream capacity failures (partial output=%s)", async (partial) => {
    const resources = AIResourceConfigService.getInstance();
    const previous = resources.current;
    const settings = structuredClone(previous);
    settings.aiResources.streaming.frameLimitBytes = 128;
    resources.apply(settings);
    const chargedBefore = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const upstreamBefore = observedUpstreamRequests.length;
    const marker = partial ? "late capacity refusal" : "early capacity refusal";
    const auditAfter = new Date();
    relayAIMockPlugin!.useOpenAI(async () => ({
      streamChunks: [
        ...(partial ? ['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'] : []),
        'data: {"choices":[{"delta":{"content":"' + "x".repeat(256) + '"}}]}\n\n',
        'data: {"usage":{"prompt_tokens":12,"completion_tokens":9,"total_tokens":21}}\n\n',
        "data: [DONE]\n\n",
      ],
    }));
    try {
      const response = await request(app)
        .post("/relay/proxy/v1/chat/completions")
        .set("Authorization", "Bearer " + openaiRelayTokenValue)
        .send({ model: openaiRelayModelId, stream: true, messages: [{ role: "user", content: marker }] });
      expect(response.status).toBe(partial ? 200 : 413);
      if (partial) {
        expect(response.text).toContain("event: error");
        expect(response.text).toContain('"type":"request_too_large"');
      }
      expect(response.text).not.toContain("[DONE]");
      expect(observedUpstreamRequests).toHaveLength(upstreamBefore + 1);
      const audit = await getAudit(openaiRelayTokenId, marker, auditAfter);
      expect(audit.outcome).toBe("failed");
      expect(await prisma.balanceTransaction.count({ where: { userId: testUserId } })).toBe(chargedBefore);
    } finally {
      resources.apply(previous);
      relayAIMockPlugin!.useOpenAI(async (ctx) => ({
        ...(ctx.body.stream === true
          ? relayAIMockPlugin!["buildOpenAIStreamReply"](ctx as any)
          : { body: relayAIMockPlugin!["buildOpenAIBody"](ctx as any) }),
      }));
    }
  });

  it("Gemini 流式 streamGenerateContent 返回分块并记录 streaming usage", async () => {
    const beforeCount = await prisma.relayUsage.count({ where: { relayTokenId: geminiRelayTokenId } });

    const relayResponse = await request(app)
      .post(`/relay/proxy/v1/models/${geminiRelayModelId}:streamGenerateContent`)
      .set("Authorization", `Bearer ${geminiRelayTokenValue}`)
      .send({
        contents: [{ parts: [{ text: "请以流式返回" }] }],
      });

    expect(relayResponse.status).toBe(200);
    expect(String(relayResponse.headers["content-type"] || "")).toContain("text/event-stream");
    expect(relayResponse.text).toContain("usageMetadata");

    const usage = await getLatestUsage(geminiRelayTokenId, beforeCount + 1);
    expect(usage).toMatchObject({
      isStreaming: true,
      requestTokens: 12,
      responseTokens: 9,
      totalTokens: 21,
    });
  });
  it("routes nested aliases, reverses protocol conversion and attributes usage without extra charges", async () => {
    const repo = RelayTokenRepository.getInstance();
    const inner = await repo.create({
      userId: testUserId,
      token: `rlt_${randomUUID().replace(/-/g, "")}`,
      name: "test inner composite",
      routingMode: "composite",
      memberTokenConfigs: [{ tokenId: openaiRelayTokenId, priority: 0, enabled: true }],
      modelMapping: { "inner-alias": openaiRelayModelId },
    });
    compositeTokenIds.push(inner.id);
    const outer = await repo.create({
      userId: testUserId,
      token: `rlt_${randomUUID().replace(/-/g, "")}`,
      name: "test outer composite",
      routingMode: "composite",
      memberTokenConfigs: [{ tokenId: inner.id, priority: 0, enabled: true }],
      modelMapping: { "public-alias": "inner-alias" },
      requestFormatTransforms: [{ sourceFormat: "anthropic", targetFormat: "openai-chat-completions" }],
    });
    compositeTokenIds.push(outer.id);
    const transactionsBefore = await prisma.balanceTransaction.count({ where: { userId: testUserId } });
    const response = await request(app)
      .post("/relay/proxy/v1/messages")
      .set("Authorization", `Bearer ${outer.token}`)
      .send({
        model: "public-alias",
        max_tokens: 32,
        messages: [{ role: "user", content: "nested composite fixture" }],
      });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.type).toBe("message");
    expect(await prisma.balanceTransaction.count({ where: { userId: testUserId } })).toBe(transactionsBefore + 1);
    const rootAfter = await prisma.relayToken.findUniqueOrThrow({ where: { id: outer.id } });
    const innerAfter = await prisma.relayToken.findUniqueOrThrow({ where: { id: inner.id } });
    expect(rootAfter.requestCount).toBe(1);
    expect(innerAfter.requestCount).toBe(1);
    expect(Number(rootAfter.usedQuota)).toBeGreaterThan(0);
    expect(Number(innerAfter.usedQuota)).toBe(Number(rootAfter.usedQuota));
    expect(await prisma.relayUsage.count({ where: { relayTokenId: { in: [outer.id, inner.id] } } })).toBe(0);
    const aggregates = await RelayUsageRepository.getInstance().aggregateByRelayTokenIds([outer.id, inner.id]);
    expect(aggregates).toHaveLength(2);
    expect(aggregates[0].totalTokens).toBeGreaterThan(0);
    await prisma.relayChannel.update({
      where: { id: openaiRelayChannelId },
      data: { allowedModels: JSON.stringify([openaiRelayModel]) },
    });
    const catalog = await request(app).get("/relay/proxy/v1/models").set("Authorization", `Bearer ${outer.token}`);
    // The catalog is protocol-specific: this outer token converts Anthropic, not OpenAI.
    expect(catalog.status).toBe(200);
    expect(catalog.body.data.map((model: any) => model.id)).toContain("public-alias");
    const streamed = await request(app)
      .post("/relay/proxy/v1/messages")
      .set("Authorization", `Bearer ${outer.token}`)
      .send({
        model: "public-alias",
        max_tokens: 32,
        stream: true,
        messages: [{ role: "user", content: "nested streaming fixture" }],
      });
    expect(streamed.status).toBe(200);
    expect(streamed.text).toContain("message_start");
    expect(streamed.text).toContain("content_block_delta");
  });

  it("claims settlement once for duplicate callbacks including a zero-cost result", async () => {
    const token = await RelayTokenRepository.getInstance().create({
      userId: testUserId,
      token: `rlt_${randomUUID().replace(/-/g, "")}`,
      routingMode: "composite",
      memberTokenConfigs: [{ tokenId: openaiRelayTokenId, priority: 0, enabled: true }],
    });
    compositeTokenIds.push(token.id);
    const requestId = randomUUID();
    const input = {
      userId: testUserId,
      relayTokenId: openaiRelayTokenId,
      compositionTokenIds: [token.id, openaiRelayTokenId],
      requestId,
      requestTokens: 3,
      responseTokens: 2,
      totalTokens: 5,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      path: "/v1/chat/completions",
      method: "POST",
      statusCode: 200,
      ipAddress: "127.0.0.1",
      isStreaming: false,
      cost: 0,
      modelName: openaiRelayModel,
      channelId: openaiRelayChannelId,
      inputRate: 0,
      outputRate: 0,
      multiplier: 1,
      cacheCreationMultiplier: 1,
      cacheReadMultiplier: 1,
      channelMultiplier: 1,
      globalMultiplier: 1,
    };
    const repo = RelayProxyRepository.getInstance();
    await Promise.all([repo.finalizeChargedUsage(input), repo.finalizeChargedUsage(input)]);
    const logical = await prisma.relayLogicalRequest.findUniqueOrThrow({
      where: { relayTokenId_requestId: { relayTokenId: openaiRelayTokenId, requestId } },
    });
    expect(await prisma.relayUsage.count({ where: { logicalRequestId: logical.id } })).toBe(1);
    const updated = await prisma.relayToken.findUniqueOrThrow({ where: { id: token.id } });
    expect(updated.totalTokens).toBe(5);
    expect(updated.requestCount).toBe(1);
  });
  it("paginates secret-free owned candidates and previews routes without persisting or calling upstream", async () => {
    const reader = await prisma.user.create({
      data: {
        username: `composite_reader_${shortSuffix}`,
        password: hashPassword("fixture_password"),
        groupId: testGroupId,
        permissionAdds: [Permission.RELAY_TOKEN_READ],
        permissionRemoves: [],
      },
    });
    const leaf = await RelayTokenRepository.getInstance().create({
      userId: reader.id,
      name: "own preview fixture",
      token: `rlt_${randomUUID().replace(/-/g, "")}`,
      channelId: openaiRelayChannelId,
    });
    const jwt = JWTAccessIns.generateToken(
      { userId: reader.id, updatedAt: reader.updateTime.toISOString(), status: reader.status },
      3600,
    );
    try {
      const candidates = await request(app)
        .get("/v1/relay/tokens/composition-candidates")
        .query({ page: 1, pageSize: 1 })
        .set("Authorization", `Bearer ${jwt}`);
      expect(candidates.status).toBe(200);
      expect(candidates.body.data.items).toHaveLength(1);
      expect(candidates.body.data.total).toBe(1);
      expect(JSON.stringify(candidates.body)).not.toContain(leaf.token);
      const count = await prisma.relayToken.count({ where: { userId: reader.id } });
      const calls = observedUpstreamRequests.length;
      const preview = await request(app)
        .post("/v1/relay/tokens/composition-preview")
        .set("Authorization", `Bearer ${jwt}`)
        .send({
          routingMode: "composite",
          memberTokenConfigs: [{ tokenId: leaf.id, priority: 0, enabled: true }],
          modelMapping: { "preview-alias": openaiRelayModelId },
        });
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(preview.body.data.models.openai).toContain("preview-alias");
      expect(preview.body.data.models.responses).toContain("preview-alias");
      expect(preview.body.data.routes.some((route: any) => route.tokenPathIds.includes(leaf.id))).toBe(true);
      expect(await prisma.relayToken.count({ where: { userId: reader.id } })).toBe(count);
      expect(observedUpstreamRequests.length).toBe(calls);
      const forbidden = await request(app)
        .post("/v1/relay/tokens/composition-preview")
        .set("Authorization", `Bearer ${jwt}`)
        .send({
          routingMode: "composite",
          memberTokenConfigs: [{ tokenId: openaiRelayTokenId, priority: 0, enabled: true }],
        });
      expect(forbidden.status).toBe(400);
      expect(JSON.stringify(forbidden.body)).not.toContain(openaiRelayTokenValue);
    } finally {
      await prisma.relayToken.delete({ where: { id: leaf.id } });
      await prisma.user.delete({ where: { id: reader.id } });
    }
  });
});
