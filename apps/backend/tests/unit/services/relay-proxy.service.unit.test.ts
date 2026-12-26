import { CONFIG_KEYS } from "@/constant/config-keys";
import { ContentSafetyService } from "@/services/system/content-safety.service";
import { getAIResourceConfig } from "@/services/infrastructure/ai-resource-config.service";
import { EventEmitter } from "events";
import http from "http";
import { Readable, Writable } from "stream";
import axios from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RelayProxyService } from "../../../src/services/relay/relay-proxy.service";
import { RELAY_CHANNEL_STATUS } from "../../../src/constant/relay-channel";
import { env } from "../../../src/config/env";
import { GatewayTimeoutError, LockBackendUnavailableError, TooManyRequestsError } from "../../../src/util/errors";
import { OperationType } from "../../../src/constant/operation-type";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  captureRelayPayload,
  closeRelayPayloadStore,
  releaseRelayPayload,
  getRelayPayloadStore,
} from "@/services/infrastructure/relay-payload.service";
import { projectRelayJson, readRelayJson } from "@/util/relay/relay-payload-json";
import { setRelayStoredRequest } from "@/util/relay/relay-request-payload";
import type { ModelPricingDto } from "@/api/dto/relay/model-pricing.dto";

vi.mock("axios", async (importOriginal) => {
  const actual = await importOriginal<typeof import("axios")>();
  return {
    ...actual,
    default: Object.assign(vi.fn(), { getUri: actual.default.getUri }),
  };
});

vi.mock("@/middleware/error-tracker", () => ({
  trackErrorForIp: vi.fn().mockResolvedValue(undefined),
}));

const axiosMock = vi.mocked(axios);

const createChannel = (id: string, name: string, upstreamHost: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name,
  status: RELAY_CHANNEL_STATUS.ENABLED,
  openaiUpstreamUrl: `https://${upstreamHost}`,
  openaiUpstreamApiKey: `${id}-key`,
  anthropicUpstreamUrl: null,
  anthropicUpstreamApiKey: null,
  geminiUpstreamUrl: null,
  geminiUpstreamApiKey: null,
  multiplier: 1,
  allowedFormats: "openai",
  allowedModels: null,
  addUserIdentifier: true,
  inputTokensIncludeCacheRead: false,
  ...overrides,
});

const createRelayToken = () => {
  const primaryChannel = createChannel("channel-primary", "Primary", "primary.example.com");
  const secondaryChannel = createChannel("channel-secondary", "Secondary", "secondary.example.com");

  return {
    id: "token-1",
    userId: "user-1",
    token: "relay-token",
    allowedModels: null,
    channelId: primaryChannel.id,
    channel: primaryChannel,
    failoverConfig: {
      enabled: true,
      maxRetries: 1,
      retryStatusCodes: ["503"],
    },
    channelConfigs: [
      {
        relayTokenId: "token-1",
        channelId: primaryChannel.id,
        priority: 0,
        channel: primaryChannel,
      },
      {
        relayTokenId: "token-1",
        channelId: secondaryChannel.id,
        priority: 1,
        channel: secondaryChannel,
      },
    ],
  } as any;
};

const createRelayTokenWithThreeChannels = () => {
  const primaryChannel = createChannel("channel-primary", "Primary", "primary.example.com", {
    allowedModels: JSON.stringify(["gpt-4o"]),
  });
  const secondaryChannel = createChannel("channel-secondary", "Secondary", "secondary.example.com", {
    allowedModels: JSON.stringify(["gpt-4o"]),
  });
  const tertiaryChannel = createChannel("channel-tertiary", "Tertiary", "tertiary.example.com");

  return {
    id: "token-1",
    userId: "user-1",
    token: "relay-token",
    allowedModels: null,
    channelId: primaryChannel.id,
    channel: primaryChannel,
    failoverConfig: {
      enabled: true,
      maxRetries: 1,
      retryStatusCodes: ["503"],
    },
    channelConfigs: [
      {
        relayTokenId: "token-1",
        channelId: primaryChannel.id,
        priority: 0,
        channel: primaryChannel,
      },
      {
        relayTokenId: "token-1",
        channelId: secondaryChannel.id,
        priority: 1,
        channel: secondaryChannel,
      },
      {
        relayTokenId: "token-1",
        channelId: tertiaryChannel.id,
        priority: 2,
        channel: tertiaryChannel,
      },
    ],
  } as any;
};

const createRelayTokenWithPooledChannel = (overrides: Record<string, unknown> = {}) => {
  const memberA = createChannel("member-a", "Member A", "member-a.example.com", {
    allowedModels: JSON.stringify(["gpt-4o-mini"]),
  });
  const memberB = createChannel("member-b", "Member B", "member-b.example.com", {
    allowedModels: JSON.stringify(["gpt-4o-mini"]),
  });
  const memberC = createChannel("member-c", "Member C", "member-c.example.com", {
    allowedModels: JSON.stringify(["gpt-4o-mini"]),
  });

  const pooledChannel = {
    ...createChannel("pool-1", "Pool", "pool.example.com"),
    channelType: "pooled",
    routingStrategy: "priority",
    routingConfig: {
      maxRetries: 2,
      retryStatusCodes: ["4xx", "5xx"],
      failbackCooldownMinutes: 0,
    },
    openaiUpstreamUrl: null,
    openaiUpstreamApiKey: null,
    poolMembers: [
      {
        id: "pool-member-a",
        memberChannelId: memberA.id,
        priority: 1,
        weight: 5,
        enabled: true,
        memberChannel: memberA,
      },
      {
        id: "pool-member-b",
        memberChannelId: memberB.id,
        priority: 2,
        weight: 1,
        enabled: true,
        memberChannel: memberB,
      },
      {
        id: "pool-member-c",
        memberChannelId: memberC.id,
        priority: 3,
        weight: 2,
        enabled: true,
        memberChannel: memberC,
      },
    ],
  };

  return {
    id: "token-pooled",
    userId: "user-1",
    token: "relay-token-pooled",
    allowedModels: null,
    channelId: pooledChannel.id,
    channel: pooledChannel,
    ...overrides,
  } as any;
};

const createRequest = (overrides: Record<string, unknown> = {}) => ({
  path: "/relay/proxy/v1/chat/completions",
  originalUrl: "/relay/proxy/v1/chat/completions",
  method: "POST",
  body: {
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hello" }],
  },
  query: {},
  headers: {
    "content-type": "application/json",
  },
  ip: "127.0.0.1",
  connection: { remoteAddress: "127.0.0.1" },
  on: vi.fn(),
  ...overrides,
});

const createService = (
  overrides: {
    redis?: Record<string, any>;
    relayConfig?: Record<string, any>;
    contentSafetyService?: ContentSafetyService;
  } = {},
) => {
  const relayTokenRepo = {
    updateChannelConfigUsage: vi.fn().mockResolvedValue(null),
    createSwitchLog: vi.fn().mockResolvedValue({ id: "switch-1" }),
  };
  const relayUsageRepo = {
    aggregateByRelayTokenIds: vi.fn().mockResolvedValue([]),
  };
  const relayProxyRepository = {
    recordUsageWithoutCharge: vi.fn().mockResolvedValue(undefined),
    recordUsageWithZeroChargeTransaction: vi.fn().mockResolvedValue(undefined),
  };
  const relayConfigService = {
    getRelayConfig: vi.fn().mockResolvedValue({
      maxConcurrency: 3,
      queueTimeout: 1000,
      enableQueue: true,
      upstreamStreamTimeout: 30000,
      globalMultiplier: 1,
      ...overrides.relayConfig,
    }),
  };
  const modelPricingService = {
    getModelPricing: vi.fn().mockResolvedValue([
      {
        model: "gpt-4o-mini",
        provider: "gpt-4o-mini",
        pricingType: "token-based",
        inputPrice: 1000,
        outputPrice: 2000,
        cacheCreationMultiplier: 1.25,
        cacheReadMultiplier: 0.1,
        supportedFormats: "openai",
      },
    ]),
  };
  const usageChargeService = {
    hasCoverageOrPositiveBalance: vi.fn().mockResolvedValue(true),
    chargeUsage: vi.fn().mockResolvedValue({ applied: true }),
  };
  const businessLogService = {
    logOperation: vi.fn().mockResolvedValue(undefined),
  };
  const relayPoolResolver = {
    resolveActiveLeafCandidates: vi.fn(
      async (
        roots: any[],
        orderMembers?: (pool: any, members: any[], context: { expandAllEligibleMembers: boolean }) => Promise<any[]>,
      ) => {
        const candidates: any[] = [];
        for (const root of roots) {
          if (!root) continue;
          if (!["pooled", "automatic-proxy-pool"].includes(root.channelType)) {
            candidates.push({ resolvedChannel: root, displayChannel: root });
            continue;
          }

          const members = (root.poolMembers ?? [])
            .filter((member: any) => member.enabled !== false && member.memberChannel)
            .map((member: any) => ({
              memberChannelId: member.memberChannelId,
              priority: member.priority,
              weight: member.weight,
              enabled: member.enabled,
            }));
          const orderedMembers = orderMembers
            ? await orderMembers(root, members, {
                expandAllEligibleMembers: root.channelType === "automatic-proxy-pool",
              })
            : members;
          for (const member of orderedMembers) {
            const sourceMember = (root.poolMembers ?? []).find(
              (candidate: any) => candidate.memberChannelId === member.memberChannelId,
            );
            if (sourceMember?.memberChannel)
              candidates.push({ resolvedChannel: sourceMember.memberChannel, displayChannel: root });
          }
        }
        return candidates;
      },
    ),
  };
  const relayChannelService = {
    resolveUniqueAccessibleDirectPooledParent: vi.fn().mockResolvedValue(null),
    resolveAutomaticPoolUsageDisplayChannel: vi.fn().mockImplementation(async (channel: any) => channel),
  };
  const configService = {
    getRelayRequestHeaderPolicy: vi.fn().mockResolvedValue({ mode: "whitelist", allowlist: [], blocklist: [] }),
    getAutoProxyPoolConfig: vi.fn().mockResolvedValue({
      cacheHitRateMinSamples: 10,
      cacheHitRateWindowHours: 168,
    }),
  };
  const contentSafetyService = {
    getPublicConfig: vi.fn().mockResolvedValue({
      requestEnabled: true,
      requestAction: "unreachable",
      requestAiEnabled: false,
      responseEnabled: true,
      responseAction: "unreachable",
      responseAiEnabled: false,
    }),
    evaluate: vi.fn().mockResolvedValue({
      text: "",
      action: "allow",
      matched: false,
      auditInputTokens: 0,
      auditOutputTokens: 0,
      auditDurationMs: 0,
      auditCost: 0,
    }),
    evaluateLocal: vi.fn().mockResolvedValue({
      text: "",
      action: "allow",
      matched: false,
      auditInputTokens: 0,
      auditOutputTokens: 0,
      auditDurationMs: 0,
      auditCost: 0,
    }),
    recordIncident: vi.fn().mockResolvedValue(undefined),
  };
  const redis = {
    isRedisAvailable: vi.fn().mockReturnValue(true),
    acquireSemaphoreSlot: vi.fn().mockResolvedValue("relay:concurrency:default:user-1:slot:1"),
    reserveSemaphoreQueueTicket: vi.fn().mockResolvedValue(1),
    tryAcquireQueuedSemaphoreSlot: vi.fn().mockResolvedValue("relay:concurrency:default:user-1:slot:1"),
    cancelSemaphoreQueueTicket: vi.fn().mockResolvedValue(true),
    deleteIfValueMatches: vi.fn().mockResolvedValue(true),
    extendIfValueMatches: vi.fn().mockResolvedValue(true),
    get: vi.fn().mockResolvedValue(null),
    delete: vi.fn().mockResolvedValue(null),
    ttl: vi.fn().mockResolvedValue(-2),
    getKeysByPattern: vi.fn().mockResolvedValue([]),
    ...overrides.redis,
  };

  const service = new RelayProxyService(
    relayTokenRepo as any,
    relayUsageRepo as any,
    relayProxyRepository as any,
    relayConfigService as any,
    modelPricingService as any,
    usageChargeService as any,
    redis as any,
    businessLogService as any,
    relayPoolResolver as any,
    undefined,
    undefined,
    configService as any,
    relayChannelService as any,
    overrides.contentSafetyService ?? (contentSafetyService as any),
  );

  return {
    service,
    relayTokenRepo,
    relayUsageRepo,
    relayProxyRepository,
    relayConfigService,
    modelPricingService,
    usageChargeService,
    businessLogService,
    relayPoolResolver,
    relayChannelService,
    configService,
    contentSafetyService,
    redis,
  };
};

describe("RelayProxyService failover", () => {
  it("replays disk request bytes across failover and settles cached usage from a disk response", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "relay-forward-test-"));
    const original = { ...env.relayPayloadStorage };
    Object.assign(env.relayPayloadStorage, { mode: "hybrid", directory });
    const { service, contentSafetyService, usageChargeService } = createService();
    Object.assign(contentSafetyService, { requiresBody: vi.fn().mockResolvedValue(false) });
    let ingress: Awaited<ReturnType<typeof captureRelayPayload>> | undefined;
    let output: Awaited<ReturnType<typeof captureRelayPayload>> | undefined;
    try {
      const request = createRequest();
      const body = JSON.stringify({ model: "gpt-4o-mini", messages: [{ role: "user", content: "a".repeat(400000) }] });
      ingress = await captureRelayPayload(Readable.from([Buffer.from(body)]), 1024 * 1024);
      const projection = await projectRelayJson(ingress, ["model", "stream", "stream_options"]);
      setRelayStoredRequest(request, ingress, projection);
      request.body = projection.fields as any;
      const sent: string[] = [];
      axiosMock.mockImplementation(async (options: any) => {
        const chunks = [];
        for await (const chunk of options.data) chunks.push(Buffer.from(chunk));
        sent.push(Buffer.concat(chunks).toString());
        return {
          status: sent.length === 1 ? 503 : 200,
          headers: { "content-type": "application/json" },
          data: Readable.from([
            Buffer.from(
              sent.length === 1
                ? '{"error":{"message":"unavailable"}}'
                : JSON.stringify({
                    result: "x".repeat(400000),
                    usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80 } },
                  }),
            ),
          ]),
        } as any;
      });
      const result = await service.forwardRequest(createRelayToken(), request);
      output = result.rawPayload;
      expect(sent).toEqual([body, body]);
      expect(output?.onDisk).toBe(true);
      expect((await readRelayJson(output!)).result.length).toBe(400000);
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({ requestTokens: 100, responseTokens: 20, cacheReadTokens: 80 }),
      );
      expect(contentSafetyService.evaluate).toHaveBeenCalledTimes(1); // error response keeps the inspection path
    } finally {
      await releaseRelayPayload(output);
      await releaseRelayPayload(ingress);
      expect(getRelayPayloadStore().snapshot()).toMatchObject({ files: 0, memoryBytes: 0, diskBytes: 0 });
      await closeRelayPayloadStore();
      Object.assign(env.relayPayloadStorage, original);
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("rejects known oversized non-stream responses without reading, failover or charging", async () => {
    const { service, usageChargeService } = createService();
    const upstream = new Readable({
      read() {
        throw new Error("oversized response body must not be read");
      },
    });
    axiosMock.mockResolvedValue({
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-length": String(getAIResourceConfig().relay.resourceGuard.maxUpstreamResponseBodyMb * 1024 * 1024 + 1),
      },
      data: upstream,
    });
    await expect(service.forwardRequest(createRelayToken(), createRequest())).rejects.toMatchObject({
      statusCode: 413,
    });
    expect(upstream.destroyed).toBe(true);
    expect(axiosMock).toHaveBeenCalledOnce();
    expect(usageChargeService.chargeUsage).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    axiosMock.mockReset();
  });

  it("uses one server-side logical request id for all attempts of an inbound request", () => {
    const { service } = createService();
    const request = createRequest();

    const first = (service as any).getLogicalRequestId(request);
    const second = (service as any).getLogicalRequestId(request);
    const separateRequest = (service as any).getLogicalRequestId(createRequest());

    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toBe(first);
    expect(separateRequest).not.toBe(first);
  });

  it("does not merge distinct requests that reuse a client request id", () => {
    const { service } = createService();
    const firstRequest = createRequest({ headers: { "x-request-id": "client-reused" } });
    const secondRequest = createRequest({ headers: { "x-request-id": "client-reused" } });

    expect((service as any).getLogicalRequestId(firstRequest)).not.toBe(
      (service as any).getLogicalRequestId(secondRequest),
    );
  });

  it("uses and caches the unique user-visible parent pool for automatic-pool billing", async () => {
    const { service, relayChannelService } = createService();
    const leaf = createChannel("claude-gwl-1", "Claude-GWL-1", "leaf.example.com") as any;
    const automaticPool = createChannel("automatic-pool", "Automatic Pool", "pool.example.com") as any;
    const billingPool = createChannel("claude-gwl", "Claude-GWL", "billing.example.com", {
      channelType: "pooled",
    }) as any;
    relayChannelService.resolveUniqueAccessibleDirectPooledParent.mockResolvedValue(billingPool);
    const parents = new Map();
    const automaticToken = { userId: "user-1", routingMode: "automatic-pool" } as any;

    await expect(
      (service as any).resolveBillingDisplayChannel(automaticToken, leaf, automaticPool, parents),
    ).resolves.toBe(billingPool);
    await expect(
      (service as any).resolveBillingDisplayChannel(automaticToken, leaf, automaticPool, parents),
    ).resolves.toBe(billingPool);
    expect(relayChannelService.resolveUniqueAccessibleDirectPooledParent).toHaveBeenCalledTimes(1);

    await expect(
      (service as any).resolveBillingDisplayChannel(
        { userId: "user-1", routingMode: "ordered" },
        leaf,
        automaticPool,
        new Map(),
      ),
    ).resolves.toBe(automaticPool);
  });

  it("treats /images/variations as OpenAI image traffic", () => {
    const { service } = createService();

    expect((service as any).isOpenAIFormat({ path: "/relay/proxy/v1/images/variations" })).toBe(true);
    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/images/variations",
          body: { model: "gpt-image-1", image: "abc" },
        },
        "openai",
      ),
    ).toBe(true);
  });

  it("uses a global concurrency key for image scope", () => {
    expect((RelayProxyService as any).getConcurrencyKey("user-1", "default")).toBe("relay:concurrency:default:user-1");
    expect((RelayProxyService as any).getConcurrencyKey("user-1", "image")).toBe("relay:concurrency:image:global");
  });

  it("detects /responses image generation requests as image scope traffic", () => {
    const { service } = createService();

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/responses",
          body: {
            tools: [{ type: "image_generation" }],
          },
        },
        "openai",
      ),
    ).toBe(true);

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/responses",
          body: {
            tools: [{ type: "web_search" }],
          },
        },
        "openai",
      ),
    ).toBe(false);
  });

  it("detects OpenAI multimodal image payloads as image scope traffic", () => {
    const { service } = createService();

    expect(
      (service as any).isImageRequest(
        createRequest({
          body: {
            model: "gpt-4o-mini",
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "describe this image" },
                  {
                    type: "image_url",
                    image_url: {
                      url: "https://example.com/example.png",
                    },
                  },
                ],
              },
            ],
          },
        }),
        "openai",
      ),
    ).toBe(true);

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/responses",
          body: {
            input: [
              {
                role: "user",
                content: [
                  { type: "input_text", text: "describe this image" },
                  {
                    type: "input_image",
                    image_url: "https://example.com/example.png",
                  },
                ],
              },
            ],
          },
        },
        "openai",
      ),
    ).toBe(true);

    expect((service as any).isImageRequest(createRequest(), "openai")).toBe(false);
  });

  it("detects Anthropic image blocks as image scope traffic", () => {
    const { service } = createService();

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/messages",
          body: {
            model: "claude-3-5-sonnet",
            max_tokens: 512,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "describe this image" },
                  {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: "image/png",
                      data: "ZmFrZS1pbWFnZQ==",
                    },
                  },
                ],
              },
            ],
          },
        },
        "anthropic",
      ),
    ).toBe(true);

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/messages",
          body: {
            model: "claude-3-5-sonnet",
            max_tokens: 512,
            messages: [{ role: "user", content: "hello" }],
          },
        },
        "anthropic",
      ),
    ).toBe(false);
  });

  it("retries an Anthropic budget rectification once on the same token channel without failover", async () => {
    const { service, modelPricingService } = createService();
    const relayToken = createRelayToken();
    const [primaryConfig, secondaryConfig] = relayToken.channelConfigs;
    const primaryChannel = primaryConfig!.channel;
    const secondaryChannel = secondaryConfig!.channel;
    Object.assign(primaryChannel, {
      allowedFormats: "anthropic",
      anthropicUpstreamUrl: "https://primary.example.com",
      anthropicUpstreamApiKey: "primary-anthropic-key",
    });
    Object.assign(secondaryChannel, {
      allowedFormats: "anthropic",
      anthropicUpstreamUrl: "https://secondary.example.com",
      anthropicUpstreamApiKey: "secondary-anthropic-key",
    });
    relayToken.normalizerConfig = {
      enabled: true,
      thinkingSignature: false,
      thinkingBudget: true,
      unsupportedImage: false,
      textOnlyModelIds: [],
      v1PathMode: "auto",
    };
    relayToken.failoverConfig.retryStatusCodes = ["503"];

    modelPricingService.getModelPricing.mockResolvedValue([
      {
        model: "Claude budget pricing",
        provider: "claude-test",
        pricingType: "token-based",
        inputPrice: 1000,
        outputPrice: 2000,
        cacheCreationMultiplier: 1.25,
        cacheReadMultiplier: 0.1,
        supportedFormats: "anthropic",
      },
    ]);

    const request = createRequest({
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2099-01-01",
        "anthropic-beta": "fixture-beta",
      },
      path: "/relay/proxy/v1/messages",
      originalUrl: "/relay/proxy/v1/messages",
      body: {
        model: "claude-test",
        max_tokens: 512,
        messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      },
    });
    const budgetError = Buffer.from(JSON.stringify({ error: { message: "budget_tokens must be at least 1024" } }));
    const retryError = Buffer.from(JSON.stringify({ error: { message: "retry failed" } }));
    axiosMock
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        data: Readable.from([budgetError]),
      })
      .mockResolvedValueOnce({
        status: 503,
        headers: { "content-type": "application/json" },
        data: Readable.from([retryError]),
      });

    await expect(service.forwardRequest(relayToken, request)).resolves.toMatchObject({ status: 503 });
    expect(axiosMock).toHaveBeenCalledTimes(2);
    for (const [config] of axiosMock.mock.calls)
      expect((config as any).headers).toMatchObject({
        "anthropic-version": "2099-01-01",
        "anthropic-beta": "fixture-beta",
        "x-api-key": "primary-anthropic-key",
      });
    expect((axiosMock.mock.calls[0]![0] as any).url).toBe("https://primary.example.com/v1/messages");
    expect((axiosMock.mock.calls[1]![0] as any).url).toBe("https://primary.example.com/v1/messages");
    const firstBody = JSON.parse((axiosMock.mock.calls[0]![0] as any).data.toString("utf8"));
    const retryBody = JSON.parse((axiosMock.mock.calls[1]![0] as any).data.toString("utf8"));
    expect(firstBody.model).toBe("claude-test");
    expect(retryBody.model).toBe("claude-test");
    expect(firstBody.thinking).toBeUndefined();
    expect(retryBody.thinking).toEqual({ type: "enabled", budget_tokens: 32000 });
    expect(retryBody.max_tokens).toBe(64000);
    expect((request.body as any).max_tokens).toBe(512);
  });

  it("detects Gemini image parts as image scope traffic", () => {
    const { service } = createService();

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/models/gemini-2.0-flash:generateContent",
          body: {
            contents: [
              {
                role: "user",
                parts: [
                  { text: "describe this image" },
                  {
                    inlineData: {
                      mimeType: "image/png",
                      data: "ZmFrZS1pbWFnZQ==",
                    },
                  },
                ],
              },
            ],
          },
        },
        "gemini",
      ),
    ).toBe(true);

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/models/gemini-2.0-flash:generateContent",
          body: {
            contents: [
              {
                role: "user",
                parts: [
                  {
                    fileData: {
                      mimeType: "image/jpeg",
                      fileUri: "gs://bucket/example.jpg",
                    },
                  },
                ],
              },
            ],
          },
        },
        "gemini",
      ),
    ).toBe(true);

    expect(
      (service as any).isImageRequest(
        {
          path: "/relay/proxy/v1/models/gemini-2.0-flash:generateContent",
          body: {
            contents: [{ role: "user", parts: [{ text: "hello" }] }],
          },
        },
        "gemini",
      ),
    ).toBe(false);
  });

  it("reports scoped redis concurrency status", async () => {
    const defaultSlot1 = "relay:concurrency:default:user-1:slot:1";
    const defaultSlot2 = "relay:concurrency:default:user-1:slot:2";
    const imageSlot1 = "relay:concurrency:image:global:slot:1";
    const ttlByKey: Record<string, number> = {
      [defaultSlot1]: 21,
      [defaultSlot2]: 18,
      [imageSlot1]: 12,
    };

    const { service } = createService({
      redis: {
        isRedisAvailable: vi.fn().mockReturnValue(true),
        getKeysByPattern: vi.fn().mockImplementation((pattern: string) => {
          if (pattern === "relay:concurrency:default:user-1:slot:*")
            return Promise.resolve([defaultSlot1, defaultSlot2]);
          if (pattern === "relay:concurrency:image:global:slot:*") return Promise.resolve([imageSlot1]);
          if (pattern === "relay:concurrency:default:user-1:queue:waiter:*")
            return Promise.resolve(["relay:concurrency:default:user-1:queue:waiter:1"]);
          if (pattern === "relay:concurrency:image:global:queue:waiter:*")
            return Promise.resolve([
              "relay:concurrency:image:global:queue:waiter:1",
              "relay:concurrency:image:global:queue:waiter:2",
            ]);
          return Promise.resolve([]);
        }),
        ttl: vi.fn().mockImplementation((key: string) => Promise.resolve(ttlByKey[key] ?? -2)),
      },
    });

    const result = await service.getConcurrencyStatus("user-1");

    expect(result.redisAvailable).toBe(true);
    expect(result.userId).toBe("user-1");
    expect(result.limits).toEqual({
      maxConcurrency: 3,
      effectiveImageMaxConcurrency: Math.min(3, env.relay.resourceGuard.imageMaxConcurrency),
      imageMaxConcurrencyCap: env.relay.resourceGuard.imageMaxConcurrency,
      enableQueue: true,
      queueTimeoutMs: 1000,
      effectiveImageQueueTimeoutMs: Math.min(1000, env.relay.resourceGuard.imageQueueTimeoutMs),
      imageQueueTimeoutMs: env.relay.resourceGuard.imageQueueTimeoutMs,
      upstreamStreamTimeoutMs: 30000,
      nonStreamUpstreamTimeoutMs: env.relay.resourceGuard.nonStreamUpstreamTimeoutMs,
    });
    expect(result.totals).toEqual({
      activeCount: 3,
      defaultScopeActiveCount: 2,
      imageScopeActiveCount: 1,
      queuedCount: 3,
      userCount: 1,
    });
    expect(result.items).toEqual([
      {
        key: "relay:concurrency:image:global",
        userId: "*",
        scope: "image",
        source: "redis",
        activeCount: 1,
        ttlSeconds: 12,
        queueLength: 2,
      },
      {
        key: "relay:concurrency:default:user-1",
        userId: "user-1",
        scope: "default",
        source: "redis",
        activeCount: 2,
        ttlSeconds: 18,
        queueLength: 1,
      },
    ]);
  });

  it("fails closed when redis concurrency backend is unavailable", async () => {
    const relayToken = createRelayToken();
    const req = createRequest();
    const { service } = createService({
      redis: {
        isRedisAvailable: vi.fn().mockReturnValue(false),
        reserveSemaphoreQueueTicket: vi.fn().mockResolvedValue(null),
      },
    });

    await expect(service.forwardRequest(relayToken, req)).rejects.toBeInstanceOf(LockBackendUnavailableError);
    expect(axiosMock).not.toHaveBeenCalled();
  });

  it("builds pooled attempt plan in priority order and derives pool failover config", async () => {
    const relayToken = createRelayTokenWithPooledChannel();
    const { service } = createService();

    const result = await (service as any).buildAttemptPlan(relayToken);

    expect(result.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
      "member-a",
      "member-b",
      "member-c",
    ]);
    expect(result.failoverConfig).toEqual({
      enabled: true,
      maxRetries: 2,
      retryStatusCodes: ["4xx", "5xx"],
      failoverThreshold: 1,
      failbackCooldownMinutes: 0,
      minCacheHitRate: null,
      cacheHitRateMinSamples: 10,
      cacheHitRateWindowHours: 168,
    });
  });

  it("carries a token automatic-pool multiplier limit into the attempt plan", async () => {
    const relayToken = createRelayTokenWithPooledChannel({
      routingMode: "automatic-pool",
      automaticProxyPoolChannel: undefined,
      failoverConfig: { enabled: false, maxAcceptedChannelMultiplier: 2.5 },
    });
    relayToken.channel.channelType = "automatic-proxy-pool";
    relayToken.automaticProxyPoolChannel = relayToken.channel;
    relayToken.channel = null;
    relayToken.channelId = null;
    const { service } = createService();

    const result = await (service as any).buildAttemptPlan(relayToken);

    expect(result.failoverConfig.maxAcceptedChannelMultiplier).toBe(2.5);
    expect(() =>
      service.assertRelayChannelMultiplierAccepted(
        { id: "equal", name: "Equal", multiplier: 2.5 },
        result.failoverConfig,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertRelayChannelMultiplierAccepted(
        { id: "expensive", name: "Expensive", multiplier: 2.500001 },
        result.failoverConfig,
      ),
    ).toThrow("exceeding the token limit 2.5");
  });

  it("fails before upstream when the first automatic-pool member exceeds the token multiplier limit", async () => {
    const relayToken = createRelayTokenWithPooledChannel({
      routingMode: "automatic-pool",
      failoverConfig: { enabled: false, maxAcceptedChannelMultiplier: 1 },
    });
    relayToken.channel.channelType = "automatic-proxy-pool";
    relayToken.channel.routingConfig = { dynamicMemberRankingEnabled: false };
    relayToken.channel.poolMembers[0].memberChannel.multiplier = 2;
    relayToken.automaticProxyPoolChannel = relayToken.channel;
    relayToken.channel = null;
    relayToken.channelId = null;
    const { service } = createService();

    await expect(service.forwardRequest(relayToken, createRequest())).rejects.toThrow("exceeding the token limit 1");
    expect(axiosMock).not.toHaveBeenCalled();
  });

  it("fails immediately when failover reaches an automatic-pool member over the token multiplier limit", async () => {
    const relayToken = createRelayTokenWithPooledChannel({
      routingMode: "automatic-pool",
      failoverConfig: { enabled: false, maxAcceptedChannelMultiplier: 1 },
    });
    relayToken.channel.channelType = "automatic-proxy-pool";
    relayToken.channel.routingConfig = { dynamicMemberRankingEnabled: false, retryStatusCodes: ["5xx"] };
    relayToken.channel.poolMembers[0].memberChannel.multiplier = 1;
    relayToken.channel.poolMembers[1].memberChannel.multiplier = 2;
    relayToken.automaticProxyPoolChannel = relayToken.channel;
    relayToken.channel = null;
    relayToken.channelId = null;
    const { service } = createService();
    axiosMock.mockResolvedValueOnce({
      status: 503,
      headers: { "content-type": "application/json" },
      data: { error: { message: "upstream unavailable" } },
    });

    await expect(service.forwardRequest(relayToken, createRequest())).rejects.toThrow("exceeding the token limit 1");
    expect(axiosMock).toHaveBeenCalledTimes(1);
  });

  it("charges a pooled token by its logical channel while retaining the executing member", async () => {
    const relayToken = createRelayTokenWithPooledChannel();
    relayToken.channel.multiplier = 1.8;
    relayToken.channel.poolMembers[0].memberChannel.multiplier = 3.6;
    const req = createRequest();
    const { service, usageChargeService } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: {
        id: "pooled-billing-response",
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
    });

    await service.forwardRequest(relayToken, req);

    expect(usageChargeService.hasCoverageOrPositiveBalance).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        modelName: "gpt-4o-mini",
        channelId: "pool-1",
      }),
    );
    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: "member-a",
        executionChannelId: "member-a",
        displayChannelId: "pool-1",
        displayChannelName: "Pool",
        channelMultiplier: 1.8,
        balanceChargeMode: "allow-negative",
      }),
    );
  });

  it("accepts a 2xx usage-only response without triggering failover", async () => {
    const relayToken = createRelayToken();
    relayToken.failoverConfig = { enabled: false, maxRetries: 0, retryStatusCodes: [] };
    const { service, relayTokenRepo } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: { id: "usage-only", usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 } },
    });

    await expect(service.forwardRequest(relayToken, createRequest())).resolves.toMatchObject({
      status: 200,
      data: { id: "usage-only" },
    });
    expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenCalledWith({
      relayTokenId: relayToken.id,
      channelId: relayToken.channel.id,
      success: true,
    });
  });

  it("shows the automatic pool's executing standalone channel without changing charging", async () => {
    const relayToken = createRelayTokenWithPooledChannel();
    relayToken.channel.channelType = "automatic-proxy-pool";
    relayToken.channel.multiplier = 99;
    relayToken.channel.timePeriodMultipliers = [
      { name: "pool-only", enabled: true, dayOfWeek: "*", startTime: "00:00", endTime: "23:59", multiplier: 9 },
    ];
    relayToken.channel.poolMembers[0].memberChannel.multiplier = 4.2;
    relayToken.routingMode = "automatic-pool";
    relayToken.automaticProxyPoolChannel = relayToken.channel;
    relayToken.channel = null;
    relayToken.channelId = null;
    const req = createRequest();
    const { service, usageChargeService } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: {
        id: "automatic-pool-response",
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
    });

    await service.forwardRequest(relayToken, req);

    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: "member-b",
        executionChannelId: "member-b",
        displayChannelId: "member-b",
        displayChannelName: "Member B",
        channelMultiplier: 1,
      }),
    );
  });

  it("keeps configured member priority when automatic pool dynamic ranking is disabled", async () => {
    const firstMember = createChannel("member-first", "First", "first.example.com", { multiplier: 9 });
    const secondMember = createChannel("member-second", "Second", "second.example.com", { multiplier: 1 });
    const poolMembers = [
      { memberChannelId: firstMember.id, priority: 0, weight: 1, enabled: true, memberChannel: firstMember },
      { memberChannelId: secondMember.id, priority: 1, weight: 1, enabled: true, memberChannel: secondMember },
    ];
    const pool = createChannel("automatic-pool", "Automatic pool", "pool.example.com", {
      channelType: "automatic-proxy-pool",
      routingConfig: { dynamicMemberRankingEnabled: false, rankingMode: "price-first" },
      poolMembers,
    });
    const { service } = createService();

    const ordered = await (service as any).orderPooledMemberChannels(pool, poolMembers);

    expect(ordered.map((member: { memberChannelId: string }) => member.memberChannelId)).toEqual([
      "member-first",
      "member-second",
    ]);
  });

  it("uses the cheapest automatic-pool member first and disables cross-request sticky fallback", async () => {
    const expensive = createChannel("member-expensive", "Expensive", "expensive.example.com", { multiplier: 4 });
    const cheap = createChannel("member-cheap", "Cheap", "cheap.example.com", { multiplier: 1 });
    const poolMembers = [
      { memberChannelId: expensive.id, priority: 0, weight: 999, enabled: true, memberChannel: expensive },
      { memberChannelId: cheap.id, priority: 1, weight: 0.01, enabled: true, memberChannel: cheap },
    ];
    const pool = createChannel("automatic-pool", "Automatic pool", "pool.example.com", {
      channelType: "automatic-proxy-pool",
      routingConfig: {
        dynamicMemberRankingEnabled: true,
        rankingMode: "price-first",
        maxRetries: 1,
        failbackCooldownMinutes: 30,
      },
      poolMembers,
    });
    const relayToken = {
      id: "automatic-token",
      userId: "user-1",
      routingMode: "automatic-pool",
      automaticProxyPoolChannel: pool,
      channel: null,
      channelId: null,
    } as any;
    const { service } = createService();

    const firstPlan = await (service as any).buildAttemptPlan(relayToken);
    const nextPlan = await (service as any).buildAttemptPlan(relayToken);

    expect(firstPlan.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
      "member-cheap",
      "member-expensive",
    ]);
    expect(nextPlan.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
      "member-cheap",
      "member-expensive",
    ]);
    expect(firstPlan.allowStickyFailover).toBe(false);
  });

  it("tries every automatic-pool member even when its configured maxRetries is zero", async () => {
    const firstMember = createChannel("member-first", "First", "first.example.com");
    const secondMember = createChannel("member-second", "Second", "second.example.com");
    const thirdMember = createChannel("member-third", "Third", "third.example.com");
    const pool = createChannel("automatic-pool", "Automatic pool", "pool.example.com", {
      channelType: "automatic-proxy-pool",
      routingConfig: { dynamicMemberRankingEnabled: false, maxRetries: 0, retryStatusCodes: ["5xx"] },
      poolMembers: [
        { memberChannelId: firstMember.id, priority: 0, weight: 1, enabled: true, memberChannel: firstMember },
        { memberChannelId: secondMember.id, priority: 1, weight: 1, enabled: true, memberChannel: secondMember },
        { memberChannelId: thirdMember.id, priority: 2, weight: 1, enabled: true, memberChannel: thirdMember },
      ],
    });
    const { service } = createService();

    const result = await (service as any).buildAttemptPlan({
      id: "automatic-token",
      userId: "user-1",
      routingMode: "automatic-pool",
      automaticProxyPoolChannel: pool,
      failoverConfig: { enabled: true, maxRetries: 0, retryStatusCodes: ["5xx"] },
    });

    expect(result.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
      firstMember.id,
      secondMember.id,
      thirdMember.id,
    ]);
    expect(result.failoverConfig).toMatchObject({
      enabled: true,
      maxRetries: 2,
      retryStatusCodes: ["5xx", "429"],
    });
  });

  it("keeps nested pooled members reachable from an automatic pool", async () => {
    const firstMember = createChannel("member-first", "First", "first.example.com");
    const secondMember = createChannel("member-second", "Second", "second.example.com");
    const thirdMember = createChannel("member-third", "Third", "third.example.com");
    const nestedPool = createChannel("nested-pool", "Nested pool", "nested.example.com", {
      channelType: "pooled",
      routingConfig: { maxRetries: 0 },
    });
    const { service } = createService();

    const ordered = await (service as any).orderPooledMemberChannels(
      nestedPool,
      [
        { memberChannelId: firstMember.id, priority: 0, weight: 1, enabled: true, memberChannel: firstMember },
        { memberChannelId: secondMember.id, priority: 1, weight: 1, enabled: true, memberChannel: secondMember },
        { memberChannelId: thirdMember.id, priority: 2, weight: 1, enabled: true, memberChannel: thirdMember },
      ],
      { expandAllEligibleMembers: true },
    );

    expect(ordered.map((member: { memberChannelId: string }) => member.memberChannelId)).toEqual([
      firstMember.id,
      secondMember.id,
      thirdMember.id,
    ]);
  });

  it("excludes token-blocked automatic pool members from the attempt plan", async () => {
    const firstMember = createChannel("member-first", "First", "first.example.com");
    const blockedMember = createChannel("member-blocked", "Blocked", "blocked.example.com");
    const pool = createChannel("automatic-pool", "Automatic pool", "pool.example.com", {
      channelType: "automatic-proxy-pool",
      routingConfig: { dynamicMemberRankingEnabled: false },
      poolMembers: [
        { memberChannelId: firstMember.id, priority: 0, weight: 1, enabled: true, memberChannel: firstMember },
        { memberChannelId: blockedMember.id, priority: 1, weight: 1, enabled: true, memberChannel: blockedMember },
      ],
    });
    const { service } = createService();

    const result = await (service as any).buildAttemptPlan({
      id: "automatic-token",
      userId: "user-1",
      routingMode: "automatic-pool",
      automaticProxyPoolChannel: pool,
      blockedAutomaticProxyPoolChannelIds: [blockedMember.id],
    });

    expect(result.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([firstMember.id]);
  });

  it.each(["buildAttemptPlan", "buildAttemptPlanLegacy"])(
    "%s excludes a direct member even when the automatic pool is billable",
    async (method) => {
      const pool = createChannel("automatic-root", "Automatic pool", "pool.example.com", {
        channelType: "automatic-proxy-pool",
      });
      const keep = createChannel("keep-member", "Keep", "keep.example.com");
      const blocked = createChannel("blocked-member", "Blocked", "blocked.example.com");
      const { service, relayPoolResolver } = createService();
      relayPoolResolver.resolveActiveLeafCandidates.mockResolvedValue([
        { resolvedChannel: keep, displayChannel: pool, billingChannel: pool },
        { resolvedChannel: blocked, displayChannel: pool, billingChannel: pool },
      ]);
      const result = await (service as any)[method]({
        id: "test-token",
        userId: "test-user",
        routingMode: "automatic-pool",
        automaticProxyPoolChannel: pool,
        blockedAutomaticProxyPoolChannelIds: [" blocked-member "],
      });
      expect(result.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([keep.id]);
      expect(result.channels[0].billingChannel.id).toBe(pool.id);
    },
  );

  it("infers the same available models for automatic and directly configured pools", async () => {
    const directToken = createRelayTokenWithPooledChannel();
    const automaticToken = createRelayTokenWithPooledChannel();
    automaticToken.channel.channelType = "automatic-proxy-pool";
    automaticToken.routingMode = "automatic-pool";
    automaticToken.automaticProxyPoolChannel = automaticToken.channel;
    automaticToken.channel = null;
    automaticToken.channelId = null;
    const { service } = createService();

    await expect(service.getAvailableModelsForToken(automaticToken, "openai")).resolves.toEqual(
      await service.getAvailableModelsForToken(directToken, "openai"),
    );
  });

  it("lists configured model mapping keys together with their available target model IDs", async () => {
    const relayToken = createRelayToken();
    relayToken.channel.allowedModels = JSON.stringify(["gpt-4o-mini"]);
    relayToken.channel.modelMapping = {
      "customer-model": "gpt-4o-mini",
      "customer-*-model": "gpt-4o-mini",
      "display-name-alias": "GPT-4o Mini",
      "unavailable-alias": "unrelated-model",
    };
    relayToken.modelMapping = { "token-model": "gpt-4o-mini" };
    relayToken.allowedModels = "gpt-4o-mini";
    const { service, modelPricingService } = createService();
    modelPricingService.getModelPricing.mockResolvedValue([
      {
        model: "GPT-4o Mini",
        provider: "gpt-4o-mini",
        pricingType: "token-based",
        inputPrice: 1000,
        outputPrice: 2000,
        supportedFormats: "openai",
      },
      {
        model: "unrelated-model",
        provider: "unrelated-model",
        pricingType: "token-based",
        inputPrice: 1000,
        outputPrice: 2000,
        supportedFormats: "openai",
      },
    ]);

    await expect(service.getAvailableModelsForToken(relayToken, "openai")).resolves.toEqual(
      ["customer-model", "customer-*-model", "display-name-alias", "gpt-4o-mini", "token-model"].sort((left, right) =>
        left.localeCompare(right),
      ),
    );
  });

  it("uses round-robin ordering for pooled members", async () => {
    const relayToken = createRelayTokenWithPooledChannel({
      channel: {
        ...createRelayTokenWithPooledChannel().channel,
        routingStrategy: "round-robin",
      },
    });
    const { service } = createService({
      redis: {
        increment: vi.fn().mockResolvedValue(2),
      },
    });

    const result = await (service as any).buildAttemptPlan(relayToken);

    expect(result.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
      "member-b",
      "member-c",
      "member-a",
    ]);
  });

  it("uses weighted-random ordering for pooled members", async () => {
    const relayToken = createRelayTokenWithPooledChannel({
      channel: {
        ...createRelayTokenWithPooledChannel().channel,
        routingStrategy: "weighted-random",
      },
    });
    const { service } = createService();
    const randomSpy = vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(0);

    try {
      const result = await (service as any).buildAttemptPlan(relayToken);
      expect(result.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
        "member-a",
        "member-b",
        "member-c",
      ]);
    } finally {
      randomSpy.mockRestore();
    }
  });

  it("keeps priority ordering for health-priority and latency-priority pooled strategies", async () => {
    const { service } = createService();

    const healthPlan = await (service as any).buildAttemptPlan(
      createRelayTokenWithPooledChannel({
        channel: {
          ...createRelayTokenWithPooledChannel().channel,
          routingStrategy: "health-priority",
        },
      }),
    );
    const latencyPlan = await (service as any).buildAttemptPlan(
      createRelayTokenWithPooledChannel({
        channel: {
          ...createRelayTokenWithPooledChannel().channel,
          routingStrategy: "latency-priority",
        },
      }),
    );

    expect(healthPlan.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
      "member-a",
      "member-b",
      "member-c",
    ]);
    expect(latencyPlan.channels.map((candidate: any) => candidate.resolvedChannel.id)).toEqual([
      "member-a",
      "member-b",
      "member-c",
    ]);
  });

  it.each([false, true])(
    "uses each physical channel's header policy on failover (forward all: %s)",
    async (forwardAllRequestHeaders) => {
      const relayToken = createRelayToken();
      relayToken.channel.routingConfig = { forwardedRequestHeaders: ["x-sdk-primary", "x-system-denied"] };
      relayToken.channelConfigs[1].channel.routingConfig = {
        forwardAllRequestHeaders,
        forwardedRequestHeaders: ["x-sdk-secondary"],
        blockedRequestHeaders: ["x-channel-denied"],
      };
      const req = createRequest({
        headers: {
          "content-type": "application/json",
          "openai-beta": "responses=fixture",
          "openai-project": "proj-fixture",
          "idempotency-key": "retry-fixture",
          authorization: "Bearer caller-fixture",
          cookie: "session=fixture",
          "x-opencode-session": "session-fixture",
          "x-sdk-primary": "primary-fixture",
          "x-sdk-secondary": "secondary-fixture",
          "x-sdk-unlisted": "unlisted-fixture",
          "x-system-denied": "drop",
          "x-channel-denied": "drop",
          "x-system-allowed": "system-fixture",
        },
      });
      const { service, relayTokenRepo, usageChargeService, businessLogService, configService } = createService();
      configService.getRelayRequestHeaderPolicy.mockResolvedValue({
        mode: "whitelist",
        allowlist: ["x-system-allowed"],
        blocklist: ["x-system-denied"],
      });

      axiosMock
        .mockResolvedValueOnce({
          status: 503,
          headers: { "content-type": "application/json" },
          data: { error: { message: "primary unavailable" } },
        })
        .mockResolvedValueOnce({
          status: 200,
          headers: { "content-type": "application/json" },
          data: {
            id: "resp-1",
            choices: [{ message: { content: "ok" } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          },
        });

      const result = await service.forwardRequest(relayToken, req);

      expect(result.status).toBe(200);
      for (const [index, key] of ["channel-primary-key", "channel-secondary-key"].entries()) {
        expect((axiosMock.mock.calls[index]?.[0] as any).headers).toHaveProperty("x-system-allowed", "system-fixture");
        expect((axiosMock.mock.calls[index]?.[0] as any).headers).not.toHaveProperty("x-system-denied");
        expect((axiosMock.mock.calls[index]?.[0] as any).headers).not.toHaveProperty("x-channel-denied");
        expect((axiosMock.mock.calls[index]?.[0] as any).headers).toMatchObject({
          "openai-beta": "responses=fixture",
          "openai-project": "proj-fixture",
          "idempotency-key": "retry-fixture",
          "x-opencode-session": "session-fixture",
          Authorization: `Bearer ${key}`,
        });
        expect((axiosMock.mock.calls[index]?.[0] as any).headers).not.toHaveProperty("cookie");
        expect((axiosMock.mock.calls[index]?.[0] as any).headers).not.toHaveProperty("authorization");
      }
      expect((axiosMock.mock.calls[0]?.[0] as any).headers).toHaveProperty("x-sdk-primary", "primary-fixture");
      expect((axiosMock.mock.calls[0]?.[0] as any).headers).not.toHaveProperty("x-sdk-secondary");
      expect((axiosMock.mock.calls[1]?.[0] as any).headers).toHaveProperty("x-sdk-secondary", "secondary-fixture");
      expect((axiosMock.mock.calls[0]?.[0] as any).headers).not.toHaveProperty("x-sdk-unlisted");
      if (forwardAllRequestHeaders) {
        expect((axiosMock.mock.calls[1]?.[0] as any).headers).toHaveProperty("x-sdk-primary", "primary-fixture");
        expect((axiosMock.mock.calls[1]?.[0] as any).headers).toHaveProperty("x-sdk-unlisted", "unlisted-fixture");
      } else {
        expect((axiosMock.mock.calls[1]?.[0] as any).headers).not.toHaveProperty("x-sdk-primary");
        expect((axiosMock.mock.calls[1]?.[0] as any).headers).not.toHaveProperty("x-sdk-unlisted");
      }
      expect(axiosMock).toHaveBeenCalledTimes(2);
      expect(axiosMock.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ url: "https://primary.example.com/v1/chat/completions" }),
      );
      expect(axiosMock.mock.calls[1]?.[0]).toEqual(
        expect.objectContaining({ url: "https://secondary.example.com/v1/chat/completions" }),
      );
      expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenNthCalledWith(1, {
        relayTokenId: "token-1",
        channelId: "channel-primary",
        success: false,
      });
      expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
        expect.objectContaining({
          relayTokenId: "token-1",
          fromChannelId: "channel-primary",
          toChannelId: "channel-secondary",
          triggerStatusCode: 503,
          attemptNumber: 1,
        }),
      );
      expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenNthCalledWith(2, {
        relayTokenId: "token-1",
        channelId: "channel-secondary",
        success: true,
      });
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({ relayTokenId: "token-1", channelId: "channel-secondary", modelName: "gpt-4o-mini" }),
      );
      expect(businessLogService.logOperation).toHaveBeenCalledWith(
        expect.objectContaining({ operationType: OperationType.RELAY_PROXY_REQUEST_SUCCESS, success: true }),
      );
    },
  );

  it("falls back when the primary channel locally rejects the model", async () => {
    const relayToken = createRelayToken();
    relayToken.channel.allowedModels = JSON.stringify(["gpt-4o"]);
    relayToken.channelConfigs[0].channel.allowedModels = JSON.stringify(["gpt-4o"]);
    const req = createRequest();
    const { service, relayTokenRepo, usageChargeService } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: {
        id: "resp-local-skip-1",
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 6, completion_tokens: 3, total_tokens: 9 },
      },
    });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(200);
    expect(axiosMock).toHaveBeenCalledTimes(1);
    expect(axiosMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ url: "https://secondary.example.com/v1/chat/completions" }),
    );
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
      expect.objectContaining({
        fromChannelId: "channel-primary",
        toChannelId: "channel-secondary",
        triggerError: expect.stringContaining("Channel does not support model gpt-4o-mini"),
      }),
    );
    expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenCalledWith({
      relayTokenId: "token-1",
      channelId: "channel-secondary",
      success: true,
    });
    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: "channel-secondary" }),
    );
  });

  it("falls back when the primary channel is missing upstream config", async () => {
    const relayToken = createRelayToken();
    relayToken.channel.openaiUpstreamUrl = null;
    relayToken.channelConfigs[0].channel.openaiUpstreamUrl = null;
    const req = createRequest();
    const { service, relayTokenRepo } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: {
        id: "resp-local-skip-2",
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      },
    });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(200);
    expect(axiosMock).toHaveBeenCalledTimes(1);
    expect(axiosMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ url: "https://secondary.example.com/v1/chat/completions" }),
    );
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
      expect.objectContaining({
        fromChannelId: "channel-primary",
        toChannelId: "channel-secondary",
        triggerError: "Channel does not have OpenAI upstream configured",
      }),
    );
  });

  it("does not fall back on locally thrown streaming balance checks before contacting upstream", async () => {
    const relayToken = createRelayToken();
    const req = createRequest({
      body: {
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "hello" }],
        stream: true,
      },
    });
    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      status: vi.fn(() => ({ json: vi.fn() })),
    };
    const { service, relayTokenRepo, usageChargeService } = createService();

    usageChargeService.hasCoverageOrPositiveBalance.mockResolvedValueOnce(false);

    const forwardStreamSpy = vi.spyOn(service as any, "forwardStreamRequest");

    try {
      await expect(service.forwardRequest(relayToken, req, res)).rejects.toThrow("Insufficient balance");

      expect(forwardStreamSpy).not.toHaveBeenCalled();
      expect(relayTokenRepo.createSwitchLog).not.toHaveBeenCalled();
      expect(relayTokenRepo.updateChannelConfigUsage).not.toHaveBeenCalled();
    } finally {
      forwardStreamSpy.mockRestore();
    }
  });

  it("rejects a non-stream request before contacting upstream when no balance or monthly-pass coverage is available", async () => {
    const relayToken = createRelayToken();
    const req = createRequest();
    const { service, usageChargeService } = createService();
    usageChargeService.hasCoverageOrPositiveBalance.mockResolvedValueOnce(false);

    await expect(service.forwardRequest(relayToken, req)).rejects.toThrow("Insufficient balance");

    expect(axiosMock).not.toHaveBeenCalled();
    expect(usageChargeService.chargeUsage).not.toHaveBeenCalled();
  });

  it("rejects an image request before contacting upstream when no balance or monthly-pass coverage is available", async () => {
    const relayToken = createRelayToken();
    const req = createRequest({
      path: "/relay/proxy/v1/images/generations",
      originalUrl: "/relay/proxy/v1/images/generations",
      body: { model: "gpt-4o-mini", prompt: "draw a cat" },
    });
    const { service, usageChargeService } = createService();
    usageChargeService.hasCoverageOrPositiveBalance.mockResolvedValueOnce(false);

    await expect(service.forwardRequest(relayToken, req, {})).rejects.toThrow("Insufficient balance");

    expect(axiosMock).not.toHaveBeenCalled();
    expect(usageChargeService.chargeUsage).not.toHaveBeenCalled();
  });

  it("rejects a lifetime quota that has already been exhausted before contacting upstream", async () => {
    const relayToken = createRelayToken();
    relayToken.quotaLimit = 10;
    relayToken.usedQuota = 10;
    const req = createRequest();
    const { service } = createService();

    await expect(service.forwardRequest(relayToken, req)).rejects.toBeInstanceOf(TooManyRequestsError);

    expect(axiosMock).not.toHaveBeenCalled();
  });

  it("rejects an exhausted rolling token quota before contacting upstream", async () => {
    const relayToken = createRelayToken();
    relayToken.quotaWindows = [{ quotaLimit: 100, quotaUnit: "token", quotaWindowHours: 1 }];
    const req = createRequest();
    const { service, relayUsageRepo } = createService();
    relayUsageRepo.aggregateByRelayTokenIds.mockResolvedValueOnce([
      {
        relayTokenId: relayToken.id,
        requestCount: 1,
        totalTokens: 100,
        chargedAmount: 0,
        coveredAmount: 0,
      },
    ]);

    await expect(service.forwardRequest(relayToken, req)).rejects.toBeInstanceOf(TooManyRequestsError);

    expect(axiosMock).not.toHaveBeenCalled();
  });

  it("rejects exhausted rolling request and amount quotas before contacting upstream", async () => {
    const relayToken = createRelayToken();
    const req = createRequest();
    const { service, relayUsageRepo } = createService();
    relayUsageRepo.aggregateByRelayTokenIds.mockImplementation(async (_ids: string[], startDate: Date) => {
      const isOneHourWindow = Date.now() - startDate.getTime() < 2 * 60 * 60 * 1000;
      return [
        {
          relayTokenId: relayToken.id,
          requestCount: isOneHourWindow ? 2 : 1,
          totalTokens: 1,
          chargedAmount: isOneHourWindow ? 0 : 1,
          coveredAmount: isOneHourWindow ? 0 : 0.5,
        },
      ];
    });

    relayToken.quotaWindows = [{ quotaLimit: 1.5, quotaUnit: "amount", quotaWindowHours: 24 }];
    await expect(service.forwardRequest(relayToken, req)).rejects.toBeInstanceOf(TooManyRequestsError);

    relayToken.quotaWindows = [{ quotaLimit: 2, quotaUnit: "request", quotaWindowHours: 1 }];
    await expect(service.forwardRequest(relayToken, req)).rejects.toBeInstanceOf(TooManyRequestsError);

    expect(axiosMock).not.toHaveBeenCalled();
  });

  it("allows a request after its rolling quota window has no active usage", async () => {
    const relayToken = createRelayToken();
    relayToken.quotaWindows = [{ quotaLimit: 1, quotaUnit: "request", quotaWindowHours: 1 }];
    const req = createRequest();
    const { service, relayUsageRepo } = createService();
    relayUsageRepo.aggregateByRelayTokenIds.mockResolvedValueOnce([]);
    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: {
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      },
    });

    await expect(service.forwardRequest(relayToken, req)).resolves.toEqual(expect.objectContaining({ status: 200 }));
    expect(axiosMock).toHaveBeenCalledTimes(1);
  });

  it("settles a request that crosses its lifetime quota boundary so the next request is blocked", async () => {
    const relayToken = createRelayToken();
    relayToken.quotaLimit = 10;
    relayToken.usedQuota = 9.999;
    const req = createRequest();
    const { service, usageChargeService } = createService();
    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: {
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
    });

    await expect(service.forwardRequest(relayToken, req)).resolves.toEqual(expect.objectContaining({ status: 200 }));
    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({ balanceChargeMode: "allow-negative" }),
    );
  });

  it("does not fall back when the relay token globally denies the model", async () => {
    const relayToken = createRelayToken();
    relayToken.allowedModels = "gpt-4o";

    const req = createRequest();
    const { service, relayTokenRepo } = createService();

    await expect(service.forwardRequest(relayToken, req)).rejects.toThrow(
      "Relay token does not allow model gpt-4o-mini",
    );

    expect(axiosMock).not.toHaveBeenCalled();
    expect(relayTokenRepo.createSwitchLog).not.toHaveBeenCalled();
    expect(relayTokenRepo.updateChannelConfigUsage).not.toHaveBeenCalled();
  });

  it("treats local skips as consuming maxRetries and reports exhausted attempts", async () => {
    const relayToken = createRelayTokenWithThreeChannels();
    const req = createRequest();
    const { service, relayTokenRepo } = createService();

    await expect(service.forwardRequest(relayToken, req)).rejects.toThrow(
      "Model gpt-4o-mini could not be routed within maxRetries=1. Attempt summary: #1 Primary: Channel does not support model gpt-4o-mini. Allowed models: gpt-4o; #2 Secondary: Channel does not support model gpt-4o-mini. Allowed models: gpt-4o",
    );

    expect(axiosMock).not.toHaveBeenCalled();
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledTimes(1);
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
      expect.objectContaining({
        fromChannelId: "channel-primary",
        toChannelId: "channel-secondary",
        triggerError: expect.stringContaining("Channel does not support model gpt-4o-mini"),
      }),
    );
    expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenCalledWith({
      relayTokenId: "token-1",
      channelId: "channel-primary",
      success: false,
    });
  });

  it("does not retry when upstream status is not in retryStatusCodes", async () => {
    const relayToken = createRelayToken();
    const req = createRequest();
    const { service, relayTokenRepo, relayProxyRepository, usageChargeService, businessLogService } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 429,
      headers: { "content-type": "application/json" },
      data: { error: { message: "rate limited" } },
    });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(429);
    expect(axiosMock).toHaveBeenCalledTimes(1);
    expect(relayTokenRepo.createSwitchLog).not.toHaveBeenCalled();
    expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenCalledWith({
      relayTokenId: "token-1",
      channelId: "channel-primary",
      success: false,
    });
    expect(relayProxyRepository.recordUsageWithZeroChargeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        relayTokenId: "token-1",
        modelName: "gpt-4o-mini",
        statusCode: 429,
        isStreaming: false,
      }),
    );
    expect(relayProxyRepository.recordUsageWithoutCharge).not.toHaveBeenCalled();
    expect(usageChargeService.chargeUsage).not.toHaveBeenCalled();
    expect(result.data).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          type: "upstream_error",
          upstream_status: 429,
        }),
      }),
    );
    expect(businessLogService.logOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operationType: OperationType.RELAY_PROXY_REQUEST_FAILED,
        success: false,
        metadata: expect.objectContaining({
          promptPreview: "hello",
          statusCode: 429,
        }),
      }),
    );
  });

  it("retries the next channel when 401 is configured in retryStatusCodes", async () => {
    const relayToken = createRelayToken();
    relayToken.failoverConfig.retryStatusCodes = ["401", "403", "405"];

    const req = createRequest();
    const disabledDirections = {
      [CONFIG_KEYS.CONTENT_SAFETY.REQUEST_ENABLED]: "false",
      [CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_ENABLED]: "false",
    };
    const getMultiple = vi
      .fn()
      .mockResolvedValueOnce(disabledDirections)
      .mockResolvedValue({ ...disabledDirections, [CONFIG_KEYS.CONTENT_SAFETY.REQUEST_ENABLED]: "true" });
    const safetyRepository = {
      getUserConfig: vi.fn(async () => null),
      listRulesForUser: vi.fn(async () => []),
    };
    const contentSafetyService = new (ContentSafetyService as any)({ getMultiple }, safetyRepository, {}, {}, {});
    const { service, relayTokenRepo, usageChargeService } = createService({ contentSafetyService });

    axiosMock
      .mockImplementationOnce(async () => {
        expect(getMultiple).toHaveBeenCalledOnce();
        expect(safetyRepository.listRulesForUser).not.toHaveBeenCalled();
        return {
          status: 401,
          headers: { "content-type": "application/json" },
          data: { error: { message: "primary unauthorized" } },
        };
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "resp-2",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
        },
      });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(200);
    expect(axiosMock).toHaveBeenCalledTimes(2);
    expect(getMultiple).toHaveBeenCalledTimes(2);
    expect(safetyRepository.getUserConfig).toHaveBeenCalledTimes(2);
    expect(safetyRepository.listRulesForUser).toHaveBeenCalledOnce();
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
      expect.objectContaining({
        relayTokenId: "token-1",
        fromChannelId: "channel-primary",
        toChannelId: "channel-secondary",
        triggerStatusCode: 401,
        attemptNumber: 1,
      }),
    );
    expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenNthCalledWith(1, {
      relayTokenId: "token-1",
      channelId: "channel-primary",
      success: false,
    });
    expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenNthCalledWith(2, {
      relayTokenId: "token-1",
      channelId: "channel-secondary",
      success: true,
    });
    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        relayTokenId: "token-1",
        channelId: "channel-secondary",
        modelName: "gpt-4o-mini",
      }),
    );
  });

  it("retries the next channel when wildcard 4xx is configured", async () => {
    const relayToken = createRelayToken();
    relayToken.failoverConfig.retryStatusCodes = ["4xx"];
    const req = createRequest();
    const { service, relayTokenRepo } = createService();

    axiosMock
      .mockResolvedValueOnce({
        status: 429,
        headers: { "content-type": "application/json" },
        data: { error: { message: "primary rate limited" } },
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "resp-3",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
        },
      });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(200);
    expect(axiosMock).toHaveBeenCalledTimes(2);
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerStatusCode: 429,
        fromChannelId: "channel-primary",
        toChannelId: "channel-secondary",
      }),
    );
  });

  it("retries the next channel for a selected-model capacity response even when 429 is not configured", async () => {
    const relayToken = createRelayToken();
    const req = createRequest();
    const { service, relayTokenRepo } = createService();

    axiosMock
      .mockResolvedValueOnce({
        status: 429,
        headers: { "content-type": "application/json" },
        data: { error: { message: "Selected model is at capacity. Please try a different model." } },
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "resp-capacity-failover",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
        },
      });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(200);
    expect(axiosMock).toHaveBeenCalledTimes(2);
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerStatusCode: 429,
        triggerError: "Selected model is at capacity. Please try a different model.",
        fromChannelId: "channel-primary",
        toChannelId: "channel-secondary",
      }),
    );
  });

  it("retries the next channel when a regex retry rule matches", async () => {
    const relayToken = createRelayToken();
    relayToken.failoverConfig.retryStatusCodes = ["/^5(02|03)$/"];
    const req = createRequest();
    const { service, relayTokenRepo } = createService();

    axiosMock
      .mockResolvedValueOnce({
        status: 503,
        headers: { "content-type": "application/json" },
        data: { error: { message: "primary unavailable" } },
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "resp-4",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 9, completion_tokens: 5, total_tokens: 14 },
        },
      });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(200);
    expect(axiosMock).toHaveBeenCalledTimes(2);
    expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerStatusCode: 503,
        fromChannelId: "channel-primary",
        toChannelId: "channel-secondary",
      }),
    );
  });

  it("truncates long user prompt previews in relay business logs", async () => {
    const relayToken = createRelayToken();
    const req = createRequest({
      body: {
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "x".repeat(800) }],
      },
    });
    const { service, businessLogService } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 429,
      headers: { "content-type": "application/json" },
      data: { error: { message: "rate limited" } },
    });

    await service.forwardRequest(relayToken, req);

    expect(businessLogService.logOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          promptPreview: expect.stringMatching(/^x{500}…$/),
        }),
      }),
    );
  });

  it("allows streaming capacity failover before any response is sent to the client", async () => {
    const relayToken = createRelayToken();
    const { service } = createService();
    const req = new EventEmitter() as any;
    req.method = "POST";
    req.path = "/relay/proxy/v1/chat/completions";
    req.ip = "127.0.0.1";
    req.connection = { remoteAddress: "127.0.0.1" };

    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      writeHead: vi.fn(() => {
        res.headersSent = true;
      }),
      write: vi.fn(),
      end: vi.fn(() => {
        res.finished = true;
        res.writableEnded = true;
      }),
      status: vi.fn(() => ({ json: vi.fn() })),
    };

    const requestSpy = vi.spyOn(http, "request").mockImplementation((options: any, callback: any) => {
      const proxyReq = new EventEmitter() as any;
      proxyReq.write = vi.fn();
      proxyReq.end = vi.fn(() => {
        const proxyRes = new EventEmitter() as any;
        proxyRes.statusCode = 429;
        proxyRes.headers = { "content-type": "application/json" };

        callback(proxyRes);
        proxyRes.emit(
          "data",
          Buffer.from(
            JSON.stringify({ error: { message: "Selected model is at capacity. Please try a different model." } }),
          ),
        );
        proxyRes.emit("end");
      });
      proxyReq.destroy = vi.fn((err?: Error) => {
        if (err) proxyReq.emit("error", err);
      });
      return proxyReq;
    });

    try {
      const result = await (service as any).forwardStreamRequest(
        relayToken,
        req,
        res,
        "http://primary.example.com/v1/chat/completions",
        { Authorization: "Bearer test-key" },
        {
          pricingType: "token-based",
          input: 0.000001,
          output: 0.000002,
          multiplier: 1,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
        },
        "gpt-4o-mini",
        "gpt-4o-mini",
        1,
        1,
        undefined,
        { model: "gpt-4o-mini", stream: true, messages: [] },
        "openai",
        1,
        1,
        "channel-primary",
        "channel-primary",
        "Primary",
        "channel-primary",
        new Date("2026-01-01T00:00:00.000Z"),
        30000,
        true,
        ["503"],
      );

      expect(result).toEqual(
        expect.objectContaining({
          handled: false,
          retryable: true,
          statusCode: 429,
        }),
      );
      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.write).not.toHaveBeenCalled();
      expect(res.end).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("retries an auto-injected OpenAI stream usage option once after a 400 response", async () => {
    const relayToken = createRelayToken();
    const { service, usageChargeService, relayProxyRepository } = createService();
    const req = new EventEmitter() as any;
    req.method = "POST";
    req.path = "/relay/proxy/v1/chat/completions";
    req.ip = "127.0.0.1";
    req.connection = { remoteAddress: "127.0.0.1" };

    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      writeHead: vi.fn(() => {
        res.headersSent = true;
      }),
      write: vi.fn(),
      end: vi.fn(() => {
        res.finished = true;
        res.writableEnded = true;
      }),
    };

    const forwardedBodies: any[] = [];
    let attempt = 0;
    const requestSpy = vi.spyOn(http, "request").mockImplementation((_options: any, callback: any) => {
      const proxyReq = new EventEmitter() as any;
      proxyReq.write = vi.fn((body: Buffer) => forwardedBodies.push(JSON.parse(body.toString("utf8"))));
      proxyReq.end = vi.fn(() => {
        const proxyRes = new EventEmitter() as any;
        proxyRes.headers = { "content-type": attempt === 0 ? "application/json" : "text/event-stream" };
        proxyRes.statusCode = attempt === 0 ? 400 : 200;
        attempt += 1;
        callback(proxyRes);
        if (proxyRes.statusCode === 400) {
          proxyRes.emit("data", Buffer.from(JSON.stringify({ error: { message: "stream_options unsupported" } })));
          proxyRes.emit("end");
          return;
        }
        proxyRes.emit(
          "data",
          Buffer.from(
            'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n',
          ),
        );
        proxyRes.emit("data", Buffer.from("data: [DONE]\n\n"));
        proxyRes.emit("end");
      });
      proxyReq.destroy = vi.fn((err?: Error) => {
        if (err) proxyReq.emit("error", err);
      });
      return proxyReq;
    });

    try {
      const result = await (service as any).forwardStreamRequest(
        relayToken,
        req,
        res,
        "http://primary.example.com/v1/chat/completions",
        { Authorization: "Bearer test-key" },
        {
          pricingType: "token-based",
          input: 0.000001,
          output: 0.000002,
          multiplier: 1,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
        },
        "gpt-4o-mini",
        "gpt-4o-mini",
        1,
        1,
        undefined,
        { model: "gpt-4o-mini", stream: true, stream_options: { include_usage: true } },
        "openai",
        1,
        1,
        "channel-primary",
        "channel-primary",
        "Primary",
        "channel-primary",
        new Date("2026-01-01T00:00:00.000Z"),
        30000,
        false,
        [],
        true,
        undefined,
        true,
      );

      expect(result).toEqual(expect.objectContaining({ handled: true, success: true, statusCode: 200 }));
      expect(forwardedBodies).toEqual([
        { model: "gpt-4o-mini", stream: true, stream_options: { include_usage: true } },
        { model: "gpt-4o-mini", stream: true },
      ]);
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({ requestTokens: 10, responseTokens: 5, totalTokens: 15 }),
      );
      expect(relayProxyRepository.recordUsageWithZeroChargeTransaction).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("does not charge when upstream streaming response is an error", async () => {
    const relayToken = createRelayToken();
    relayToken.channel.allowedModels = JSON.stringify(["Primary pricing"]);
    relayToken.channelConfigs[1]!.channel.allowedModels = JSON.stringify(["Secondary pricing"]);
    const req = createRequest({
      body: { model: "gpt-4o-mini", messages: [{ role: "user", content: "hello" }], stream: true },
    });
    const res = { headersSent: false, writableEnded: false, finished: false, status: vi.fn(() => ({ json: vi.fn() })) };
    const { service, relayTokenRepo, modelPricingService } = createService();
    const pricing = {
      provider: "gpt-4o-mini",
      pricingType: "token-based",
      inputPrice: 1000,
      outputPrice: 2000,
      cacheCreationMultiplier: 1,
      cacheReadMultiplier: 1,
      supportedFormats: "openai",
    };
    modelPricingService.getModelPricing.mockResolvedValue([
      { ...pricing, model: "Primary pricing" },
      { ...pricing, model: "Secondary pricing" },
    ]);
    const forwardStreamSpy = vi
      .spyOn(service as any, "forwardStreamRequest")
      .mockRejectedValueOnce(new GatewayTimeoutError("primary timeout"))
      .mockResolvedValueOnce({ handled: true, success: true, retryable: false, statusCode: 200 });

    try {
      const result = await service.forwardRequest(relayToken, req, res);

      expect(result.status).toBe(200);
      expect(forwardStreamSpy).toHaveBeenCalledTimes(2);
      for (const [index, modelName] of ["Primary pricing", "Secondary pricing"].entries()) {
        const params = forwardStreamSpy.mock.calls[index]![0] as any;
        expect(params).toEqual(
          expect.objectContaining({ selectedModelName: modelName, selectedModelId: "gpt-4o-mini" }),
        );
        expect(JSON.parse(params.bodyBuffer.toString("utf8"))).toEqual(
          expect.objectContaining({ model: "gpt-4o-mini" }),
        );
      }
      expect(relayTokenRepo.createSwitchLog).toHaveBeenCalledWith(
        expect.objectContaining({
          fromChannelId: "channel-primary",
          toChannelId: "channel-secondary",
          triggerError: "primary timeout",
          attemptNumber: 1,
        }),
      );
      expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenNthCalledWith(1, {
        relayTokenId: "token-1",
        channelId: "channel-primary",
        success: false,
      });
      expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenNthCalledWith(2, {
        relayTokenId: "token-1",
        channelId: "channel-secondary",
        success: true,
      });
    } finally {
      forwardStreamSpy.mockRestore();
    }
  });

  it("does not switch channels after a streaming response has already started", async () => {
    const relayToken = createRelayToken();
    const req = createRequest({
      body: { model: "gpt-4o-mini", messages: [{ role: "user", content: "hello" }], stream: true },
    });
    const resStatusJson = vi.fn();
    const res = {
      headersSent: true,
      writableEnded: false,
      finished: false,
      status: vi.fn(() => ({ json: resStatusJson })),
    };
    const { service, relayTokenRepo } = createService();
    const forwardStreamSpy = vi
      .spyOn(service as any, "forwardStreamRequest")
      .mockRejectedValueOnce(new GatewayTimeoutError("stream interrupted after first chunk"));

    try {
      const result = await service.forwardRequest(relayToken, req, res);

      expect(result.status).toBe(504);
      expect(forwardStreamSpy).toHaveBeenCalledTimes(1);
      expect(relayTokenRepo.createSwitchLog).not.toHaveBeenCalled();
      expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenCalledWith({
        relayTokenId: "token-1",
        channelId: "channel-primary",
        success: false,
      });
      expect(res.status).not.toHaveBeenCalled();
    } finally {
      forwardStreamSpy.mockRestore();
    }
  });

  it("does not charge when upstream streaming response is an error", async () => {
    const relayToken = createRelayToken();
    const req = new EventEmitter() as any;
    req.method = "POST";
    req.path = "/relay/proxy/v1/chat/completions";
    req.ip = "127.0.0.1";
    req.connection = { remoteAddress: "127.0.0.1" };

    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      writeHead: vi.fn(() => {
        res.headersSent = true;
      }),
      write: vi.fn(),
      end: vi.fn(() => {
        res.finished = true;
        res.writableEnded = true;
      }),
      status: vi.fn(() => ({ json: vi.fn() })),
    };

    const { service, relayProxyRepository, usageChargeService } = createService();

    const requestSpy = vi.spyOn(http, "request").mockImplementation((options: any, callback: any) => {
      const proxyReq = new EventEmitter() as any;
      proxyReq.write = vi.fn();
      proxyReq.end = vi.fn(() => {
        const proxyRes = new EventEmitter() as any;
        proxyRes.statusCode = 503;
        proxyRes.headers = { "content-type": "application/json" };

        callback(proxyRes);
        proxyRes.emit("data", Buffer.from(JSON.stringify({ error: { message: "temporary unavailable" } })));
        proxyRes.emit("end");
      });
      proxyReq.destroy = vi.fn((err?: Error) => {
        if (err) proxyReq.emit("error", err);
      });
      return proxyReq;
    });

    try {
      const result = await (service as any).forwardStreamRequest(
        relayToken,
        req,
        res,
        "http://primary.example.com/v1/chat/completions",
        { Authorization: "Bearer test-key" },
        {
          pricingType: "token-based",
          input: 0.000001,
          output: 0.000002,
          multiplier: 1,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
        },
        "gpt-4o-mini",
        "gpt-4o-mini",
        1,
        1,
        undefined,
        { model: "gpt-4o-mini", stream: true, messages: [] },
        "openai",
        1,
        1,
        "channel-primary",
        "channel-primary",
        "Primary",
        "channel-primary",
        new Date("2026-01-01T00:00:00.000Z"),
        30000,
        false,
        ["503"],
      );

      expect(result).toEqual(
        expect.objectContaining({
          handled: true,
          success: false,
          statusCode: 503,
        }),
      );
      expect(relayProxyRepository.recordUsageWithZeroChargeTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-1",
          relayTokenId: "token-1",
          modelName: "gpt-4o-mini",
          statusCode: 503,
          isStreaming: true,
        }),
      );
      expect(relayProxyRepository.recordUsageWithoutCharge).not.toHaveBeenCalled();
      expect(usageChargeService.chargeUsage).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("cancels an oversized streaming error body immediately without success or charging", async () => {
    const relayToken = createRelayToken();
    const req = new EventEmitter() as any;
    req.method = "POST";
    req.path = "/relay/proxy/v1/chat/completions";
    req.ip = "127.0.0.1";
    req.connection = { remoteAddress: "127.0.0.1" };

    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      writeHead: vi.fn(() => {
        res.headersSent = true;
      }),
      write: vi.fn(),
      end: vi.fn(() => {
        res.finished = true;
        res.writableEnded = true;
      }),
      status: vi.fn(() => ({ json: vi.fn() })),
    };

    const { service, relayProxyRepository, usageChargeService } = createService();

    const requestSpy = vi.spyOn(http, "request").mockImplementation((options: any, callback: any) => {
      const proxyReq = new EventEmitter() as any;
      proxyReq.write = vi.fn();
      proxyReq.end = vi.fn(() => {
        const proxyRes = new EventEmitter() as any;
        proxyRes.statusCode = 503;
        proxyRes.headers = { "content-type": "application/json" };

        proxyRes.destroy = vi.fn((error: Error) => proxyRes.emit("error", error));
        callback(proxyRes);
        proxyRes.emit("data", Buffer.alloc(env.aiRequestLog.responseBodyBytes + 1));
        expect(proxyRes.destroy).toHaveBeenCalledOnce();
      });
      proxyReq.destroy = vi.fn((err?: Error) => {
        if (err) proxyReq.emit("error", err);
      });
      return proxyReq;
    });

    try {
      await expect(
        (service as any).forwardStreamRequest(
          relayToken,
          req,
          res,
          "http://primary.example.com/v1/chat/completions",
          { Authorization: "Bearer test-key" },
          {
            pricingType: "token-based",
            input: 0.000001,
            output: 0.000002,
            multiplier: 1,
            cacheCreationMultiplier: 1.25,
            cacheReadMultiplier: 0.1,
          },
          "gpt-4o-mini",
          "gpt-4o-mini",
          1,
          1,
          undefined,
          { model: "gpt-4o-mini", stream: true, messages: [] },
          "openai",
          1,
          1,
          "channel-primary",
          "channel-primary",
          "Primary",
          "channel-primary",
          new Date("2026-01-01T00:00:00.000Z"),
          30000,
          false,
          ["503"],
        ),
      ).rejects.toMatchObject({ statusCode: 413 });

      expect(relayProxyRepository.recordUsageWithZeroChargeTransaction).not.toHaveBeenCalled();
      expect(relayProxyRepository.recordUsageWithoutCharge).not.toHaveBeenCalled();
      expect(usageChargeService.chargeUsage).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("does not mistake normal request-body close for client disconnect", async () => {
    const relayToken = createRelayToken();
    const req = new EventEmitter() as any;
    req.method = "POST";
    req.path = "/relay/proxy/v1/chat/completions";
    req.ip = "127.0.0.1";
    req.connection = { remoteAddress: "127.0.0.1" };

    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      writeHead: vi.fn(() => {
        res.headersSent = true;
      }),
      write: vi.fn(),
      end: vi.fn(() => {
        res.finished = true;
        res.writableEnded = true;
      }),
      status: vi.fn(() => ({ json: vi.fn() })),
    };

    const { service, relayProxyRepository, usageChargeService } = createService();

    const requestSpy = vi.spyOn(http, "request").mockImplementation((options: any, callback: any) => {
      const proxyReq = new EventEmitter() as any;
      proxyReq.write = vi.fn();
      proxyReq.end = vi.fn(() => {
        const proxyRes = new EventEmitter() as any;
        proxyRes.statusCode = 200;
        proxyRes.headers = { "content-type": "text/event-stream" };

        callback(proxyRes);
        proxyRes.emit(
          "data",
          Buffer.from(
            'data: {"choices":[{"delta":{"content":"hello"}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n',
          ),
        );
        req.emit("close");
        proxyRes.emit("data", Buffer.from("data: [DONE]\n\n"));
        proxyRes.emit("end");
      });
      proxyReq.destroy = vi.fn((err?: Error) => {
        if (err) proxyReq.emit("error", err);
      });
      return proxyReq;
    });

    try {
      const result = await (service as any).forwardStreamRequest(
        relayToken,
        req,
        res,
        "http://primary.example.com/v1/chat/completions",
        { Authorization: "Bearer test-key" },
        {
          pricingType: "token-based",
          input: 0.000001,
          output: 0.000002,
          multiplier: 1,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
        },
        "gpt-4o-mini",
        "gpt-4o-mini",
        1,
        1,
        undefined,
        { model: "gpt-4o-mini", stream: true, messages: [] },
        "openai",
        1,
        1,
        "channel-primary",
        "channel-primary",
        "Primary",
        "channel-primary",
        new Date("2026-01-01T00:00:00.000Z"),
        30000,
        false,
        ["503"],
      );

      expect(result).toEqual(
        expect.objectContaining({
          handled: true,
          success: true,
          statusCode: 200,
        }),
      );
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          relayTokenId: "token-1",
          isStreaming: true,
          statusCode: 200,
          totalTokens: 15,
        }),
      );
      expect(relayProxyRepository.recordUsageWithZeroChargeTransaction).not.toHaveBeenCalled();
      expect(relayProxyRepository.recordUsageWithoutCharge).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("still charges when the client disconnects after upstream streaming has started", async () => {
    const relayToken = createRelayToken();
    const req = new EventEmitter() as any;
    req.method = "POST";
    req.path = "/relay/proxy/v1/chat/completions";
    req.ip = "127.0.0.1";
    req.connection = { remoteAddress: "127.0.0.1" };

    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      writeHead: vi.fn(() => {
        res.headersSent = true;
      }),
      write: vi.fn(),
      end: vi.fn(() => {
        res.finished = true;
        res.writableEnded = true;
      }),
      status: vi.fn(() => ({ json: vi.fn() })),
    };

    const { service, relayProxyRepository, usageChargeService } = createService();

    const requestSpy = vi.spyOn(http, "request").mockImplementation((options: any, callback: any) => {
      const proxyReq = new EventEmitter() as any;
      proxyReq.write = vi.fn();
      proxyReq.end = vi.fn(() => {
        const proxyRes = new EventEmitter() as any;
        proxyRes.statusCode = 200;
        proxyRes.headers = { "content-type": "text/event-stream" };

        callback(proxyRes);
        proxyRes.emit(
          "data",
          Buffer.from(
            'data: {"choices":[{"delta":{"content":"hello"}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n',
          ),
        );
        queueMicrotask(() => req.emit("aborted"));
        proxyRes.emit("data", Buffer.from("data: [DONE]\n\n"));
        proxyRes.emit("end");
      });
      proxyReq.destroy = vi.fn((err?: Error) => {
        if (err) proxyReq.emit("error", err);
      });
      return proxyReq;
    });

    try {
      const result = await (service as any).forwardStreamRequest(
        relayToken,
        req,
        res,
        "http://primary.example.com/v1/chat/completions",
        { Authorization: "Bearer test-key" },
        {
          pricingType: "token-based",
          input: 0.000001,
          output: 0.000002,
          multiplier: 1,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
        },
        "gpt-4o-mini",
        "gpt-4o-mini",
        1,
        1,
        undefined,
        { model: "gpt-4o-mini", stream: true, messages: [] },
        "openai",
        1,
        1,
        "channel-primary",
        "channel-primary",
        "Primary",
        "channel-primary",
        new Date("2026-01-01T00:00:00.000Z"),
        30000,
        false,
        ["503"],
      );

      expect(result).toEqual(
        expect.objectContaining({
          handled: true,
          success: false,
          statusCode: 499,
          clientDisconnected: true,
        }),
      );
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          relayTokenId: "token-1",
          isStreaming: true,
          statusCode: 499,
          totalTokens: 15,
        }),
      );
      expect(usageChargeService.chargeUsage).toHaveBeenCalledOnce();
      expect(relayProxyRepository.recordUsageWithZeroChargeTransaction).not.toHaveBeenCalled();
      expect(relayProxyRepository.recordUsageWithoutCharge).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("charges Gemini streaming usage with fresh input after cached content", async () => {
    const relayToken = createRelayToken();
    const req = new EventEmitter() as any;
    req.method = "POST";
    req.path = "/relay/proxy/v1beta/models/gemini-2.5-pro:streamGenerateContent";
    req.ip = "127.0.0.1";
    req.connection = { remoteAddress: "127.0.0.1" };

    const res = {
      headersSent: false,
      writableEnded: false,
      finished: false,
      writeHead: vi.fn(() => {
        res.headersSent = true;
      }),
      write: vi.fn(),
      end: vi.fn(() => {
        res.finished = true;
        res.writableEnded = true;
      }),
    };

    const { service, usageChargeService } = createService();
    const requestSpy = vi.spyOn(http, "request").mockImplementation((_options: any, callback: any) => {
      const proxyReq = new EventEmitter() as any;
      proxyReq.write = vi.fn();
      proxyReq.end = vi.fn(() => {
        const proxyRes = new EventEmitter() as any;
        proxyRes.statusCode = 200;
        proxyRes.headers = { "content-type": "application/x-ndjson" };

        callback(proxyRes);
        proxyRes.emit(
          "data",
          Buffer.from(
            '{"candidates":[{"content":{"parts":[{"text":"hello"}]}}],"usageMetadata":{"promptTokenCount":1000,"cachedContentTokenCount":300,"candidatesTokenCount":20,"totalTokenCount":1020}}\n',
          ),
        );
        proxyRes.emit("end");
      });
      proxyReq.destroy = vi.fn((err?: Error) => {
        if (err) proxyReq.emit("error", err);
      });
      return proxyReq;
    });

    try {
      const result = await (service as any).forwardStreamRequest(
        relayToken,
        req,
        res,
        "http://primary.example.com/v1beta/models/gemini-2.5-pro:streamGenerateContent",
        { Authorization: "Bearer test-key" },
        {
          pricingType: "token-based",
          input: 0.000001,
          output: 0.000002,
          multiplier: 1,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
        },
        "gemini-2.5-pro",
        "gemini-2.5-pro",
        1,
        1,
        undefined,
        { model: "gemini-2.5-pro", contents: [], stream: true },
        "gemini",
        1,
        1,
        "channel-primary",
        "channel-primary",
        "Primary",
        "channel-primary",
        new Date("2026-01-01T00:00:00.000Z"),
        30000,
        false,
        [],
        true,
      );

      expect(result).toEqual(expect.objectContaining({ handled: true, success: true, statusCode: 200 }));
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          requestTokens: 700,
          responseTokens: 20,
          totalTokens: 720,
          cacheReadTokens: 300,
          cacheCreationTokens: 0,
          isStreaming: true,
        }),
      );
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("records zero-cost streaming usage with the allow-negative settlement policy", async () => {
    const relayToken = createRelayToken();
    const { service, usageChargeService } = createService();

    await expect(
      (service as any).finalizeStreamUsage(relayToken, {
        requestTokens: 10,
        responseTokens: 0,
        totalTokens: 10,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        cost: 0,
        inputRate: 0,
        outputRate: 0,
        multiplier: 1,
        cacheCreationMult: 1.25,
        cacheReadMult: 0.1,
        executionChannelId: "channel-primary",
        displayChannelId: "channel-primary",
        displayChannelName: "Primary",
        channelId: "channel-primary",
        monthlyPassCoverageAt: new Date("2026-01-01T00:00:00.000Z"),
        path: "/v1/chat/completions",
        method: "POST",
        statusCode: 200,
        ipAddress: "127.0.0.1",
        modelName: "gpt-4o-mini",
        modelId: "gpt-4o-mini",
        totalOutputTime: 20,
        timeToFirstByte: 5,
      }),
    ).resolves.toBeUndefined();

    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        cost: 0,
        isStreaming: true,
        balanceChargeMode: "allow-negative",
      }),
    );
  });

  it("streams image responses directly instead of buffering Axios response data", async () => {
    const relayToken = createRelayToken();
    const req = createRequest({
      path: "/relay/proxy/v1/images/generations",
      originalUrl: "/relay/proxy/v1/images/generations",
      body: {
        model: "gpt-4o-mini",
        prompt: "draw a cat",
      },
      once: vi.fn(),
      off: vi.fn(),
    });
    const responseChunks: Buffer[] = [];
    const res = new Writable({
      write(chunk, _encoding, callback) {
        responseChunks.push(Buffer.from(chunk));
        callback();
      },
    }) as any;
    res.headersSent = false;
    res.writeHead = vi.fn((statusCode: number, headers: Record<string, unknown>) => {
      res.headersSent = true;
      res.statusCode = statusCode;
      res.headers = headers;
      return res;
    });

    const { service, usageChargeService } = createService();
    const upstreamBody = Buffer.from(JSON.stringify({ data: [{ b64_json: "abc123" }] }));

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-length": String(upstreamBody.length),
        connection: "keep-alive",
      },
      data: Readable.from([upstreamBody]),
    });

    const result = await service.forwardRequest(relayToken, req, res);

    expect(result.status).toBe(200);
    expect(result.data).toEqual({});
    expect(Buffer.concat(responseChunks).toString()).toBe(upstreamBody.toString());
    expect(res.writeHead).toHaveBeenCalledWith(
      200,
      expect.objectContaining({
        "content-type": "application/json",
      }),
    );
    expect(res.headers["content-length"]).toBeUndefined();
    expect(res.headers.connection).toBeUndefined();
    expect(axiosMock).toHaveBeenCalledWith(
      expect.objectContaining({
        responseType: "stream",
        maxContentLength: Infinity,
        data: expect.any(Buffer),
      }),
    );
    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        relayTokenId: "token-1",
        channelId: "channel-primary",
        isStreaming: false,
        responseTokens: Math.ceil(upstreamBody.length / 4),
        balanceChargeMode: "allow-negative",
      }),
    );
  });

  it("passes timeMultiplier from channel timePeriodMultipliers to chargeUsage", async () => {
    const relayToken = createRelayToken();
    // Set a time rule that always matches (every day, full day)
    relayToken.channel.timePeriodMultipliers = [
      {
        name: "always-on",
        enabled: true,
        dayOfWeek: "",
        startTime: "00:00",
        endTime: "23:59",
        multiplier: 2.5,
      },
    ];
    // Set channel multiplier to a distinct value for verification
    relayToken.channel.multiplier = 1.5;

    const req = createRequest();
    const { service, usageChargeService } = createService();

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json" },
      data: {
        id: "time-multiplier-test",
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
    });

    const result = await service.forwardRequest(relayToken, req);

    expect(result.status).toBe(200);
    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelMultiplier: 1.5,
        timeMultiplier: 2.5,
        globalMultiplier: 1, // relayConfig.globalMultiplier = 1
      }),
    );
  });

  it("uses streamed response byte length for image token estimation", () => {
    const { service } = createService();

    const result = service.calculateTokens(
      { model: "gpt-4o-mini", prompt: "draw a cat" },
      { __relayForwardedResponseByteLength: 33 },
      true,
    );

    expect(result.responseTokens).toBe(9);
    expect(result.totalTokens).toBe(result.requestTokens + 9);
  });

  it("injects OpenAI Chat stream usage without changing explicit caller options", () => {
    const { service } = createService();

    const injected = (service as any).addOpenAIStreamUsageOption(
      { model: "gpt-4o-mini", stream: true, stream_options: { include_logprobs: true } },
      "openai",
      "/relay/proxy/v1/chat/completions",
    );
    expect(injected).toEqual({
      autoInjected: true,
      body: {
        model: "gpt-4o-mini",
        stream: true,
        stream_options: { include_logprobs: true, include_usage: true },
      },
    });

    const explicit = (service as any).addOpenAIStreamUsageOption(
      { model: "gpt-4o-mini", stream: true, stream_options: { include_usage: false } },
      "openai",
      "/relay/proxy/v1/chat/completions",
    );
    expect(explicit.autoInjected).toBe(false);
    expect(explicit.body.stream_options).toEqual({ include_usage: false });

    const responses = (service as any).addOpenAIStreamUsageOption(
      { model: "gpt-4o-mini", stream: true },
      "openai",
      "/relay/proxy/v1/responses",
    );
    expect(responses).toEqual({ autoInjected: false, body: { model: "gpt-4o-mini", stream: true } });
  });

  it("does not estimate uncached input when upstream explicitly reports zero input tokens", () => {
    const { service } = createService();

    const result = service.calculateTokens(
      { model: "kimi-k3", messages: [{ role: "user", content: "Reply exactly: ok" }] },
      {
        usage: {
          input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 90,
          output_tokens: 16,
        },
      },
      true,
    );

    expect(result).toEqual({
      requestTokens: 0,
      responseTokens: 16,
      totalTokens: 16,
      cacheCreationTokens: 0,
      cacheReadTokens: 90,
    });
  });

  it("subtracts cache reads and writes from cache-inclusive OpenAI input", () => {
    const { service } = createService();

    expect(
      service.calculateTokens(
        { model: "gpt-4o", messages: [{ role: "user", content: "hello" }] },
        {
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 20,
            total_tokens: 1020,
            prompt_tokens_details: { cached_tokens: 300 },
            cache_creation_input_tokens: 200,
          },
        },
        true,
      ),
    ).toEqual({
      requestTokens: 500,
      responseTokens: 20,
      totalTokens: 520,
      cacheCreationTokens: 200,
      cacheReadTokens: 300,
    });
  });

  it.each([0, 20])("preserves zero fresh input for fully cached usage with %s output tokens", (outputTokens) => {
    const { service } = createService();
    for (const response of [
      {
        usage: {
          prompt_tokens: 1000,
          completion_tokens: outputTokens,
          total_tokens: 1000 + outputTokens,
          prompt_tokens_details: { cached_tokens: 1000 },
        },
      },
      {
        usageMetadata: {
          promptTokenCount: 1000,
          candidatesTokenCount: outputTokens,
          totalTokenCount: 1000 + outputTokens,
          cachedContentTokenCount: 1000,
        },
      },
    ]) {
      expect(service.calculateTokens({ prompt: "Synthetic fixture" }, response, true)).toEqual({
        requestTokens: 0,
        responseTokens: outputTokens,
        totalTokens: outputTokens,
        cacheCreationTokens: 0,
        cacheReadTokens: 1000,
      });
    }
  });

  it("subtracts Gemini cached content tokens from cache-inclusive prompt tokens", () => {
    const { service } = createService();

    expect(
      service.calculateTokens(
        { model: "gemini-2.5-pro", contents: [{ role: "user", parts: [{ text: "hello" }] }] },
        {
          usageMetadata: {
            promptTokenCount: 1000,
            candidatesTokenCount: 20,
            totalTokenCount: 1020,
            cachedContentTokenCount: 300,
          },
        },
        true,
      ),
    ).toEqual({
      requestTokens: 700,
      responseTokens: 20,
      totalTokens: 720,
      cacheCreationTokens: 0,
      cacheReadTokens: 300,
    });
  });

  it("keeps Anthropic fresh input unchanged when cache tokens are reported separately", () => {
    const { service } = createService();

    expect(
      service.calculateTokens(
        { model: "claude-sonnet", messages: [{ role: "user", content: "hello" }] },
        {
          usage: {
            input_tokens: 700,
            output_tokens: 20,
            cache_read_input_tokens: 300,
            cache_creation_input_tokens: 100,
          },
        },
        false,
      ),
    ).toMatchObject({
      requestTokens: 700,
      responseTokens: 20,
      cacheCreationTokens: 100,
      cacheReadTokens: 300,
    });
  });

  describe("RelayProxyService model mapping forwarding", () => {
    it.each(["deepseek-ai/DeepSeek-V4.1-Flash", "deepseek-flash", "deepseek-v4.1-flash"])(
      "sends identical upstream JSON for original identity and aliases: %s",
      async (requestedModel) => {
        const modelId = "deepseek-ai/DeepSeek-V4.1-Flash";
        const relayToken = createRelayToken();
        relayToken.channelConfigs = [relayToken.channelConfigs[0]];
        relayToken.failoverConfig = { enabled: false };
        Object.assign(relayToken.channel, {
          allowedFormats: "openai-chat-completions",
          allowedModels: JSON.stringify([modelId]),
          modelMapping: { "deepseek-flash": modelId, "deepseek-v4.1-flash": modelId },
        });
        const body = { model: requestedModel, messages: [{ role: "user", content: "fixture" }], max_tokens: 32 };
        const req = createRequest({ body: Buffer.from(JSON.stringify(body, null, 2)) });
        const { service, modelPricingService } = createService();
        modelPricingService.getModelPricing.mockResolvedValue([
          {
            model: "DeepSeek Flash",
            provider: modelId,
            supportedFormats: "openai-chat-completions",
            pricingType: "token-based",
            inputPrice: 1000,
            outputPrice: 2000,
            cacheCreationMultiplier: 1,
            cacheReadMultiplier: 1,
          },
        ]);
        axiosMock.mockResolvedValueOnce({
          status: 200,
          headers: { "content-type": "application/json" },
          data: {
            choices: [{ message: { content: "ok" } }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          },
        });
        expect((await service.forwardRequest(relayToken, req)).status).toBe(200);
        expect(axiosMock).toHaveBeenCalledOnce();
        const upstream = axiosMock.mock.calls[0]![0] as unknown as {
          data: Buffer;
          headers: Record<string, unknown>;
          url: string;
        };
        expect(JSON.parse(upstream.data.toString("utf8"))).toEqual({ ...body, model: modelId });
        expect(upstream.headers["Content-Length"]).toBe(upstream.data.length);
        expect(upstream.url).toBe("https://primary.example.com/v1/chat/completions");
      },
    );

    it.each([
      ["openai-chat-completions", "/v1/chat/completions", false],
      ["openai-responses", "/v1/responses", false],
      ["anthropic", "/v1/messages", false],
      ["gemini", "/v1beta/models/Shared-Upstream-ID:generateContent", false],
      ["openai-chat-completions", "/v1/chat/completions", true],
      ["openai-responses", "/v1/responses", true],
      ["anthropic", "/v1/messages", true],
      ["gemini", "/v1beta/models/customer-model:generateContent", true],
    ] as const)(
      "uses the channel pricing name and upstream model ID for %s (mapping: %s, %s)",
      async (format, path, mapped) => {
        const modelId = "Shared-Upstream-ID";
        const requestedModel = mapped ? "customer-model" : modelId;
        const relayToken = createRelayToken();
        Object.assign(relayToken.channel, {
          allowedFormats: format,
          allowedModels: JSON.stringify(["Channel pricing"]),
          modelMapping: mapped ? { "customer-model": modelId } : null,
          anthropicUpstreamUrl: "https://primary.example.com",
          anthropicUpstreamApiKey: "anthropic-key",
          geminiUpstreamUrl: "https://primary.example.com",
          geminiUpstreamApiKey: "gemini-fixture+&=/key",
        });
        const req = createRequest({
          path: "/relay/proxy" + path,
          originalUrl: "/relay/proxy" + path,
          query: { alt: "json", trace: "query-fixture", key: "sk-rlt-caller-fixture", token: "sk-rlt-caller-fixture" },
          body:
            format === "gemini"
              ? { contents: [{ role: "user", parts: [{ text: "hello" }] }] }
              : { model: requestedModel, messages: [{ role: "user", content: "hello" }], max_tokens: 100 },
        });
        const { service, modelPricingService, usageChargeService } = createService();
        const pricing = {
          provider: modelId,
          pricingType: "token-based",
          inputPrice: 3000,
          outputPrice: 4000,
          cacheCreationMultiplier: 1,
          cacheReadMultiplier: 1,
          supportedFormats: format,
        };
        modelPricingService.getModelPricing.mockResolvedValue([
          { ...pricing, model: "Other channel pricing", inputPrice: 1000, outputPrice: 2000 },
          { ...pricing, model: "Channel pricing" },
        ]);
        axiosMock.mockResolvedValueOnce({
          status: 200,
          headers: { "content-type": "application/json" },
          data: {
            choices: [{ message: { content: "ok" } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, input_tokens: 10, output_tokens: 5 },
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
          },
        });

        await expect(service.forwardRequest(relayToken, req)).resolves.toEqual(
          expect.objectContaining({ status: 200 }),
        );
        const upstream = axiosMock.mock.calls[0]![0] as unknown as { data: Buffer; url: string; params: unknown };
        expect(upstream.params).toEqual({ alt: "json", trace: "query-fixture" });
        expect(req.query).toHaveProperty("key", "sk-rlt-caller-fixture");
        const wireBody = JSON.parse(upstream.data.toString("utf8"));
        if (format === "gemini") {
          expect(upstream.url).toContain("/models/Shared-Upstream-ID:generateContent");
          expect(new URL(upstream.url).searchParams.getAll("key")).toEqual(["gemini-fixture+&=/key"]);
          expect(wireBody).not.toHaveProperty("model");
        } else expect(wireBody.model).toBe(modelId);
        expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
          expect.objectContaining({ modelId, modelName: "Channel pricing", inputRate: 0.003, outputRate: 0.004 }),
        );
      },
    );

    it("chooses the channel's compatible pricing format among entries sharing an upstream ID", async () => {
      const relayToken = createRelayToken();
      relayToken.channel.allowedModels = JSON.stringify(["OpenAI pricing"]);
      const { service, modelPricingService, usageChargeService } = createService();
      const pricing = {
        provider: "Shared-Upstream-ID",
        pricingType: "token-based",
        inputPrice: 1000,
        outputPrice: 2000,
        cacheCreationMultiplier: 1,
        cacheReadMultiplier: 1,
      };
      modelPricingService.getModelPricing.mockResolvedValue([
        { ...pricing, model: "Anthropic pricing", supportedFormats: "anthropic" },
        { ...pricing, model: "OpenAI pricing", supportedFormats: "openai-chat-completions" },
      ]);
      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: { choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      });
      await service.forwardRequest(relayToken, createRequest({ body: { model: "Shared-Upstream-ID", messages: [] } }));
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({ modelId: "Shared-Upstream-ID", modelName: "OpenAI pricing" }),
      );
    });

    it("prefers an explicit channel pricing name that equals the shared upstream ID", async () => {
      const relayToken = createRelayToken();
      relayToken.channel.allowedModels = JSON.stringify(["Shared-Upstream-ID"]);
      const { service, modelPricingService, usageChargeService } = createService();
      const pricing = {
        provider: "Shared-Upstream-ID",
        pricingType: "token-based",
        inputPrice: 1000,
        outputPrice: 2000,
        cacheCreationMultiplier: 1,
        cacheReadMultiplier: 1,
      };
      modelPricingService.getModelPricing.mockResolvedValue([
        { ...pricing, model: "Other pricing", supportedFormats: "openai-chat-completions" },
        { ...pricing, model: "Shared-Upstream-ID", supportedFormats: "openai-chat-completions" },
      ]);
      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: { choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      });
      await service.forwardRequest(relayToken, createRequest({ body: { model: "Shared-Upstream-ID", messages: [] } }));
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({ modelId: "Shared-Upstream-ID", modelName: "Shared-Upstream-ID" }),
      );
    });

    it("rejects requests by display name when it differs from the upstream model ID", async () => {
      const { service, modelPricingService } = createService();
      modelPricingService.getModelPricing.mockResolvedValue([
        { model: "Display name", provider: "Upstream-ID", supportedFormats: "openai" },
      ]);
      await expect(
        service.forwardRequest(createRelayToken(), createRequest({ body: { model: "Display name" } })),
      ).rejects.toThrow("is not configured");
      expect(axiosMock).not.toHaveBeenCalled();
    });

    it("accepts an uppercase model ID and preserves its casing in the upstream body", async () => {
      const relayToken = createRelayToken();
      relayToken.channel.allowedModels = JSON.stringify(["Claude Sonnet"]);
      const req = createRequest({
        body: { model: "Claude-Sonnet-4-20250514", messages: [{ role: "user", content: "hello" }] },
      });
      const { service, modelPricingService } = createService();
      modelPricingService.getModelPricing.mockResolvedValue([
        {
          model: "Claude Sonnet",
          provider: "Claude-Sonnet-4-20250514",
          pricingType: "token-based",
          inputPrice: 1000,
          outputPrice: 2000,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
          supportedFormats: "openai",
        },
      ]);

      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "id-response",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      });

      await expect(service.forwardRequest(relayToken, req)).resolves.toEqual(expect.objectContaining({ status: 200 }));

      const upstreamRequest = axiosMock.mock.calls[0]?.[0] as unknown as { data: Buffer };
      expect(JSON.parse(upstreamRequest.data.toString("utf8"))).toEqual(
        expect.objectContaining({ model: "Claude-Sonnet-4-20250514" }),
      );
    });

    it("preserves a mixed-case upstream model ID", async () => {
      const relayToken = createRelayToken();
      relayToken.channel.allowedModels = JSON.stringify(["minimax-m3"]);
      const req = createRequest({
        body: { model: "MiniMax-M3", messages: [{ role: "user", content: "hello" }] },
      });
      const { service, modelPricingService } = createService();
      modelPricingService.getModelPricing.mockResolvedValue([
        {
          model: "minimax-m3",
          provider: "MiniMax-M3",
          pricingType: "token-based",
          inputPrice: 1000,
          outputPrice: 2000,
          cacheCreationMultiplier: 1.25,
          cacheReadMultiplier: 0.1,
          supportedFormats: "openai",
        },
      ]);

      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "minimax-response",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      });

      await expect(service.forwardRequest(relayToken, req)).resolves.toEqual(expect.objectContaining({ status: 200 }));

      const upstreamRequest = axiosMock.mock.calls[0]?.[0] as unknown as { data: Buffer };
      expect(JSON.parse(upstreamRequest.data.toString("utf8"))).toEqual(
        expect.objectContaining({ model: "MiniMax-M3" }),
      );
    });

    it("forwards a channel-mapped alias under the mapped upstream model", async () => {
      const relayToken = createRelayToken();
      relayToken.channel.allowedModels = JSON.stringify(["gpt-4o-mini"]);
      relayToken.channel.modelMapping = { "gpt-4o": "gpt-4o-mini" };
      const req = createRequest({
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hello" }] },
      });
      const { service, usageChargeService } = createService();

      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "mapped-response",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      });

      const result = await service.forwardRequest(relayToken, req);

      expect(result.status).toBe(200);
      expect(axiosMock).toHaveBeenCalledTimes(1);
      const upstreamRequest = axiosMock.mock.calls[0]?.[0] as unknown as { data: Buffer; url: string };
      expect(upstreamRequest).toEqual(
        expect.objectContaining({ url: "https://primary.example.com/v1/chat/completions" }),
      );
      expect(Buffer.isBuffer(upstreamRequest.data)).toBe(true);
      expect(JSON.parse(upstreamRequest.data.toString("utf8"))).toEqual(
        expect.objectContaining({ model: "gpt-4o-mini" }),
      );
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({ modelName: "gpt-4o-mini" }),
      );
    });

    it("accepts a channel-mapped alias when the token only allows the mapped target model", async () => {
      const relayToken = createRelayToken();
      relayToken.allowedModels = "gpt-4o-mini";
      relayToken.channel.allowedModels = JSON.stringify(["gpt-4o-mini"]);
      relayToken.channel.modelMapping = { "gpt-4o": "gpt-4o-mini" };
      const req = createRequest({
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hello" }] },
      });
      const { service } = createService();

      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "mapped-response",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      });

      await expect(service.forwardRequest(relayToken, req)).resolves.toEqual(expect.objectContaining({ status: 200 }));
      expect(axiosMock).toHaveBeenCalledTimes(1);
    });

    it("does not throw a not-configured error for an alias resolvable only through a channel mapping", async () => {
      const relayToken = createRelayToken();
      relayToken.channel.allowedModels = JSON.stringify(["gpt-4o-mini"]);
      relayToken.channel.modelMapping = { "gpt-4o": "gpt-4o-mini" };
      const req = createRequest({
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hello" }] },
      });
      const { service } = createService();

      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "mapped-response",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      });

      await expect(service.forwardRequest(relayToken, req)).resolves.toEqual(expect.objectContaining({ status: 200 }));
      expect(axiosMock).toHaveBeenCalledTimes(1);
    });

    it("keeps a sticky preferred channel first when its channel mapping makes the alias eligible", async () => {
      const relayToken = createRelayToken();
      relayToken.failoverConfig = {
        enabled: true,
        maxRetries: 1,
        retryStatusCodes: ["503"],
        failbackCooldownMinutes: 30,
      };
      relayToken.channel.allowedModels = JSON.stringify(["gpt-4o"]);
      relayToken.channelConfigs[0].channel.allowedModels = JSON.stringify(["gpt-4o"]);
      relayToken.channelConfigs[1].channel.allowedModels = JSON.stringify(["gpt-4o-mini"]);
      relayToken.channelConfigs[1].channel.modelMapping = { "gpt-4o": "gpt-4o-mini" };
      const req = createRequest({
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hello" }] },
      });
      const { service } = createService({
        redis: {
          get: vi.fn().mockResolvedValue("channel-secondary"),
        },
      });

      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: {
          id: "mapped-response",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      });

      const result = await service.forwardRequest(relayToken, req);

      expect(result.status).toBe(200);
      expect(axiosMock).toHaveBeenCalledTimes(1);
      expect(axiosMock.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ url: "https://secondary.example.com/v1/chat/completions" }),
      );
    });

    it("lists token aliases and their targets on unrestricted channels without exposing unrelated catalog models", async () => {
      const relayToken = createRelayToken();
      relayToken.modelMapping = { "customer-model": "gpt-4o-mini" };
      const { service, modelPricingService } = createService();
      const catalog = await modelPricingService.getModelPricing();
      modelPricingService.getModelPricing.mockResolvedValue([
        ...catalog,
        { ...catalog[0]!, model: "unrelated-model", provider: "unrelated-model" },
      ]);

      await expect(service.getAvailableModelsForToken(relayToken, "openai")).resolves.toEqual([
        "customer-model",
        "gpt-4o-mini",
      ]);
    });

    it("applies a protocol transform once when discovering mapped models", async () => {
      const token = createRelayToken();
      token.requestFormatTransforms = [
        { sourceFormat: "anthropic", targetFormat: "openai-chat-completions" },
        { sourceFormat: "openai-chat-completions", targetFormat: "openai-responses" },
      ];
      token.modelMappingRules = [{ source: "alias", target: "gpt-4o-mini", preference: "mapping-first" }];
      for (const edge of token.channelConfigs) edge.channel.allowedFormats = "openai-chat-completions";
      const { service, modelPricingService } = createService();
      const catalog = await modelPricingService.getModelPricing();
      modelPricingService.getModelPricing.mockResolvedValue(
        catalog.map((row: ModelPricingDto) => ({ ...row, supportedFormats: "openai-chat-completions" })),
      );
      await expect(service.getAvailableModelsForToken(token, "anthropic")).resolves.toContain("alias");
    });

    it("retries the original model on a channel without the mapped target and bills the successful model", async () => {
      const token = createRelayToken();
      token.modelMappingRules = [{ source: "gpt-4o", target: "gpt-4o-mini", preference: "mapping-first" }];
      token.channelConfigs[0].channel.allowedModels = '["gpt-4o-mini"]';
      token.channelConfigs[1].channel.allowedModels = '["gpt-4o"]';
      const request = createRequest({ body: { model: "gpt-4o", messages: [{ role: "user", content: "fixture" }] } });
      const original = structuredClone(request.body);
      const { service, modelPricingService, usageChargeService } = createService();
      const catalog = await modelPricingService.getModelPricing();
      modelPricingService.getModelPricing.mockResolvedValue([
        ...catalog,
        { ...catalog[0]!, model: "gpt-4o", provider: "gpt-4o" },
      ]);
      axiosMock.mockResolvedValueOnce({
        status: 503,
        headers: {},
        data: { error: { message: "fixture unavailable" } },
      });
      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: { choices: [{ message: { content: "fixture" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
      });
      await expect(service.forwardRequest(token, request)).resolves.toMatchObject({ status: 200 });
      expect(
        axiosMock.mock.calls.map(([config]) => {
          const upstream = config as unknown as { data: Buffer };
          return JSON.parse(upstream.data.toString("utf8")).model;
        }),
      ).toEqual(["gpt-4o-mini", "gpt-4o"]);
      expect(request.body).toEqual(original);
      expect(usageChargeService.chargeUsage).toHaveBeenCalledOnce();
      expect(usageChargeService.chargeUsage.mock.calls[0]?.[0]).toMatchObject({
        modelId: "gpt-4o",
        channelId: "channel-secondary",
      });
    });
  });

  describe("calculateCost with pre-processed requestTokens", () => {
    it("calculates cost correctly when requestTokens already has cache read subtracted", () => {
      const { service } = createService();

      // requestTokens is already processed (1000 - 200 = 800)
      const result = (service as any).calculateCost(
        800, // requestTokens (already processed, cache read subtracted)
        500, // responseTokens
        1500, // totalTokens
        { input: 0.01, output: 0.02 }, // rateConfig (per 1M tokens)
        1.0, // globalMultiplier
        100, // cacheCreationTokens
        200, // cacheReadTokens
        1.25, // cacheCreationMultiplier
        0.1, // cacheReadMultiplier
      );

      // Input cost = 800 * 0.01 + 100 * 0.01 * 1.25 + 200 * 0.01 * 0.1
      //            = 8 + 1.25 + 0.2 = 9.45
      // Output cost = 500 * 0.02 = 10
      // Total = 19.45
      expect(result.cost).toBe(19.45);
      expect(result.inputRate).toBe(0.01);
      expect(result.outputRate).toBe(0.02);
    });

    it("calculates cost correctly when requestTokens does not need cache read subtraction", () => {
      const { service } = createService();

      // requestTokens is already the billing-ready value (no subtraction needed)
      const result = (service as any).calculateCost(
        1000, // requestTokens (already processed, no subtraction needed)
        500, // responseTokens
        1500, // totalTokens
        { input: 0.01, output: 0.02 }, // rateConfig
        1.0, // globalMultiplier
        100, // cacheCreationTokens
        200, // cacheReadTokens
        1.25, // cacheCreationMultiplier
        0.1, // cacheReadMultiplier
      );

      // Input cost = 1000 * 0.01 + 100 * 0.01 * 1.25 + 200 * 0.01 * 0.1
      //            = 10 + 1.25 + 0.2 = 11.45
      // Output cost = 500 * 0.02 = 10
      // Total = 21.45
      expect(result.cost).toBe(21.45);
    });

    it("handles case where requestTokens is zero after processing", () => {
      const { service } = createService();

      // requestTokens was processed to 0 (max(0, 100 - 200) = 0)
      const result = (service as any).calculateCost(
        0, // requestTokens (already processed to 0)
        500, // responseTokens
        600, // totalTokens
        { input: 0.01, output: 0.02 }, // rateConfig
        1.0, // globalMultiplier
        0, // cacheCreationTokens
        200, // cacheReadTokens
        1.25, // cacheCreationMultiplier
        0.1, // cacheReadMultiplier
      );

      // Input cost = 0 * 0.01 + 0 + 200 * 0.01 * 0.1 = 0.2
      // Output cost = 500 * 0.02 = 10
      // Total = 10.2
      expect(result.cost).toBe(10.2);
    });

    it("defaults inputTokensIncludeCacheRead to false when not provided", () => {
      const { service } = createService();

      const result = (service as any).calculateCost(
        1000, // requestTokens
        500, // responseTokens
        1500, // totalTokens
        { input: 0.01, output: 0.02 }, // rateConfig
        1.0, // globalMultiplier
        0, // cacheCreationTokens
        200, // cacheReadTokens
        1.25, // cacheCreationMultiplier
        0.1, // cacheReadMultiplier
        // inputTokensIncludeCacheRead not provided, should default to false
      );

      // Should behave as if inputTokensIncludeCacheRead = false
      // Base request tokens = 1000 (no subtraction)
      // Input cost = 1000 * 0.01 + 200 * 0.01 * 0.1 = 10 + 0.2 = 10.2
      // Output cost = 500 * 0.02 = 10
      // Total = 20.2
      expect(result.cost).toBe(20.2);
    });

    it("works correctly with per-request pricing (ignores inputTokensIncludeCacheRead)", () => {
      const { service } = createService();

      const result = (service as any).calculateCost(
        1000, // requestTokens
        500, // responseTokens
        1500, // totalTokens
        { pricingType: "per-request", fixedPrice: 0.05 }, // per-request pricing
        2.0, // globalMultiplier
        100, // cacheCreationTokens
        200, // cacheReadTokens
        1.25, // cacheCreationMultiplier
        0.1, // cacheReadMultiplier
        true, // inputTokensIncludeCacheRead (should be ignored)
      );

      // Per-request pricing: fixedPrice * globalMultiplier = 0.05 * 2.0 = 0.1
      expect(result.cost).toBe(0.1);
      expect(result.inputRate).toBe(0);
      expect(result.outputRate).toBe(0);
    });

    it("applies globalMultiplier 2.0 to token-based cost (cost doubles)", () => {
      const { service } = createService();

      const result = (service as any).calculateCost(
        1000,
        500,
        1500,
        { input: 0.01, output: 0.02 },
        2.0, // globalMultiplier
        0,
        0,
        1,
        1,
      );

      // Input cost = 1000 * 0.01 = 10
      // Output cost = 500 * 0.02 = 10
      // Total = (10+10) * 2.0 = 40
      expect(result.cost).toBe(40);
    });

    it("applies globalMultiplier 0.5 to token-based cost (cost halves / discount)", () => {
      const { service } = createService();

      const result = (service as any).calculateCost(
        1000,
        500,
        1500,
        { input: 0.01, output: 0.02 },
        0.5, // globalMultiplier (discount)
        0,
        0,
        1,
        1,
      );

      // Input cost = 1000 * 0.01 = 10
      // Output cost = 500 * 0.02 = 10
      // Total = (10+10) * 0.5 = 10
      expect(result.cost).toBe(10);
    });

    it("applies globalMultiplier 0 (cost becomes 0)", () => {
      const { service } = createService();

      const result = (service as any).calculateCost(
        1000,
        500,
        1500,
        { input: 0.01, output: 0.02 },
        0, // globalMultiplier (zero)
        0,
        0,
        1,
        1,
      );

      // (10+10) * 0 = 0
      expect(result.cost).toBe(0);
    });

    it("applies globalMultiplier with pre-request pricing", () => {
      const { service } = createService();

      const result = (service as any).calculateCost(
        0,
        0,
        0,
        { pricingType: "per-request", fixedPrice: 0.1 },
        3.0, // globalMultiplier
        0,
        0,
        1,
        1,
      );

      // 0.1 * 3.0 = 0.30000000000000004 (IEEE 754)
      // Math.ceil(0.30000000000000004 * 10000) / 10000 = 0.3001
      expect(result.cost).toBe(0.3001);
    });

    it("returns multiplier field equal to globalMultiplier", () => {
      const { service } = createService();

      const result = (service as any).calculateCost(1000, 500, 1500, { input: 0.01, output: 0.02 }, 2.5, 0, 0, 1, 1);

      expect(result.multiplier).toBe(2.5);
    });
  });
});
