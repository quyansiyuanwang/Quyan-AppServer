import { EventEmitter } from "events";
import { Readable, Writable } from "stream";
import axios from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RelayProxyService } from "../../../src/services/relay/relay-proxy.service";
import { RELAY_CHANNEL_STATUS } from "../../../src/constant/relay-channel";
import { PayloadTooLargeError } from "../../../src/util/errors";
import { env } from "@/config/env";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  captureRelayPayload,
  releaseRelayPayload,
  closeRelayPayloadStore,
  getRelayPayloadStore,
} from "@/services/infrastructure/relay-payload.service";
import { projectRelayJson } from "@/util/relay/relay-payload-json";
import { setRelayStoredRequest } from "@/util/relay/relay-request-payload";

vi.mock("axios", async (importOriginal) => {
  const actual = await importOriginal<typeof import("axios")>();
  return {
    ...actual,
    default: vi.fn(),
  };
});

vi.mock("@/middleware/error-tracker", () => ({
  trackErrorForIp: vi.fn().mockResolvedValue(undefined),
}));

const axiosMock = vi.mocked(axios);

const createChannel = (id: string, name: string, upstreamHost: string) => ({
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
});

const createRelayToken = () => {
  const primaryChannel = createChannel("channel-primary", "Primary", "primary.example.com");

  return {
    id: "token-1",
    userId: "user-1",
    token: "relay-token",
    allowedModels: null,
    channelId: primaryChannel.id,
    channel: primaryChannel,
    failoverConfig: {
      enabled: false,
      maxRetries: 0,
      retryStatusCodes: [],
    },
    channelConfigs: [
      {
        relayTokenId: "token-1",
        channelId: primaryChannel.id,
        priority: 0,
        channel: primaryChannel,
      },
    ],
  } as any;
};

const createService = () => {
  const relayTokenRepo = {
    updateChannelConfigUsage: vi.fn().mockResolvedValue(null),
    createSwitchLog: vi.fn().mockResolvedValue({ id: "switch-1" }),
  };
  const relayUsageRepo = {};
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
    }),
  };
  const modelPricingService = {
    getModelPricing: vi.fn().mockResolvedValue([
      {
        model: "Image channel pricing",
        provider: "gpt-image-1",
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
    resolveActiveLeafCandidates: vi.fn(async (roots: any[]) =>
      roots.filter(Boolean).map((channel: any) => ({ resolvedChannel: channel, displayChannel: channel })),
    ),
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
    acquireSemaphoreSlot: vi.fn().mockResolvedValue("relay:concurrency:image:global:slot:1"),
    reserveSemaphoreQueueTicket: vi.fn().mockResolvedValue(1),
    tryAcquireQueuedSemaphoreSlot: vi.fn().mockResolvedValue("relay:concurrency:image:global:slot:1"),
    cancelSemaphoreQueueTicket: vi.fn().mockResolvedValue(true),
    deleteIfValueMatches: vi.fn().mockResolvedValue(true),
    extendIfValueMatches: vi.fn().mockResolvedValue(true),
  };
  const configService = {
    getRelayRequestHeaderPolicy: vi.fn().mockResolvedValue({ mode: "whitelist", allowlist: [], blocklist: [] }),
    getAutoProxyPoolConfig: vi.fn().mockResolvedValue({
      cacheHitRateMinSamples: 10,
      cacheHitRateWindowHours: 168,
    }),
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
    { withRead: vi.fn(async (_channelId: string, action: () => Promise<unknown>) => action()) } as any,
    configService as any,
    undefined,
    contentSafetyService as any,
  );

  return {
    service,
    relayTokenRepo,
    relayProxyRepository,
    relayConfigService,
    modelPricingService,
    usageChargeService,
    businessLogService,
    relayPoolResolver,
    redis,
  };
};

const createMultipartImageRequest = (body: Buffer) => {
  const req = new EventEmitter() as any;
  req.path = "/relay/proxy/v1/images/edits";
  req.originalUrl = "/relay/proxy/v1/images/edits";
  req.method = "POST";
  req.body = body;
  req.query = {};
  req.headers = {
    "content-type": "multipart/form-data; boundary=----test-boundary",
    "content-length": String(body.length),
    "openai-beta": "images=fixture",
    "openai-project": "proj-fixture",
    "x-client-request-id": "image-fixture",
    cookie: "session=fixture",
  };
  req.ip = "127.0.0.1";
  req.connection = { remoteAddress: "127.0.0.1" };
  return req;
};

const createResponseCapture = () => {
  const chunks: Buffer[] = [];
  const res = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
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
  return { res, chunks };
};

// Synthetic fixture with the token counts from the reported multimodal billing regression.
const multimodalUsage = {
  prompt_tokens: 40665,
  completion_tokens: 2053,
  total_tokens: 42718,
  prompt_tokens_details: { cached_tokens: 38016, image_tokens: 405 },
};

describe("RelayProxyService image runtime", () => {
  it("spools large multimodal requests and image responses while preserving cached usage", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "relay-image-spool-"));
    const original = { ...env.relayPayloadStorage };
    Object.assign(env.relayPayloadStorage, { mode: "hybrid", directory });
    const { service, usageChargeService } = createService();
    Object.assign((service as any).contentSafetyService, { requiresBody: vi.fn().mockResolvedValue(false) });
    const token = createRelayToken();
    token.channel.inputTokensIncludeCacheRead = true;
    const body = Buffer.from(
      JSON.stringify({
        model: "gpt-image-1",
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "data:image/png;base64," + "x".repeat(400000) } }],
          },
        ],
      }),
    );
    const payload = await captureRelayPayload(Readable.from([body]), body.length);
    try {
      const req = createMultipartImageRequest(Buffer.alloc(0));
      req.path = "/relay/proxy/v1/chat/completions";
      req.originalUrl = req.path;
      req.headers = { "content-type": "application/json" };
      const projection = await projectRelayJson(payload, ["model", "stream", "stream_options"]);
      setRelayStoredRequest(req, payload, projection);
      req.body = projection.fields;
      const upstream = Buffer.from(
        JSON.stringify({ data: [{ b64_json: "r".repeat(400000) }], usage: multimodalUsage }),
      );
      let sent: Buffer | undefined;
      axiosMock.mockImplementation(async (options: any) => {
        const chunks: Buffer[] = [];
        for await (const chunk of options.data) chunks.push(Buffer.from(chunk));
        sent = Buffer.concat(chunks);
        return { status: 200, headers: { "content-type": "application/json" }, data: Readable.from([upstream]) } as any;
      });
      const { res, chunks } = createResponseCapture();
      await service.forwardRequest(token, req, res);
      expect(sent).toEqual(body);
      expect(Buffer.concat(chunks)).toEqual(upstream);
      expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
        expect.objectContaining({ requestTokens: 2649, responseTokens: 2053, cacheReadTokens: 38016 }),
      );
    } finally {
      await releaseRelayPayload(payload);
      expect(getRelayPayloadStore().snapshot()).toMatchObject({ files: 0, diskBytes: 0, memoryBytes: 0 });
      await closeRelayPayloadStore();
      Object.assign(env.relayPayloadStorage, original);
      await rm(directory, { recursive: true, force: true });
    }
  });
  beforeEach(() => {
    vi.clearAllMocks();
    axiosMock.mockReset();
  });

  it("settles actual cached usage for successive requests containing historical tool images", async () => {
    const relayToken = createRelayToken();
    relayToken.channel.inputTokensIncludeCacheRead = true;
    relayToken.channel.multiplier = 0.06;
    const { service, usageChargeService, modelPricingService } = createService();
    modelPricingService.getModelPricing.mockResolvedValue([
      {
        model: "Image channel pricing",
        provider: "gpt-image-1",
        pricingType: "token-based",
        inputPrice: 105,
        outputPrice: 420,
        cacheCreationMultiplier: 1.25,
        cacheReadMultiplier: 0.02,
        supportedFormats: "openai",
      },
    ]);
    const messages: any[] = [
      { role: "system", content: "Keep this test prefix stable." },
      { role: "user", content: "Inspect the rendered region." },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "render-fixture", type: "function", function: { name: "render", arguments: "{}" } }],
      },
      {
        role: "tool",
        tool_call_id: "render-fixture",
        content: [
          { type: "text", text: "Rendered region" },
          { type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } },
          { type: "image_url", image_url: { url: "https://images.example.com/region.png" } },
        ],
      },
    ];

    for (let index = 0; index < 2; index++) {
      const req = createMultipartImageRequest(Buffer.alloc(0));
      req.path = "/relay/proxy/v1/chat/completions";
      req.originalUrl = req.path;
      req.headers = { "content-type": "application/json" };
      req.body = { model: "gpt-image-1", messages: structuredClone(messages) };
      const { res, chunks } = createResponseCapture();
      const upstreamBody = Buffer.from(
        JSON.stringify({ choices: [{ message: { content: "Fixture response" } }], usage: multimodalUsage }),
      );
      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: Readable.from([upstreamBody.subarray(0, 25), upstreamBody.subarray(25)]),
      });

      await service.forwardRequest(relayToken, req, res);

      expect(Buffer.concat(chunks)).toEqual(upstreamBody);
      expect(usageChargeService.chargeUsage).toHaveBeenNthCalledWith(
        index + 1,
        expect.objectContaining({
          requestTokens: 2649,
          responseTokens: 2053,
          totalTokens: 4702,
          cacheReadTokens: 38016,
          cacheCreationTokens: 0,
          contextTokens: 40665,
          cost: 0.0733,
        }),
      );
      const forwarded = axiosMock.mock.calls[index]![0] as unknown as { data: Buffer };
      expect(JSON.parse(forwarded.data.toString()).messages).toEqual(messages);
      messages.push({ role: "assistant", content: "Fixture response" }, { role: "user", content: "Continue." });
    }
    expect(usageChargeService.chargeUsage).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "legacy cache fields",
      format: "openai-chat-completions",
      response: { usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_cache_hit_tokens: 300 } },
      inputIncludesCache: true,
      input: 700,
      cacheRead: 300,
      cacheCreation: 0,
    },
    {
      name: "duplicate cache aliases",
      format: "openai-chat-completions",
      response: {
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 20,
          prompt_cache_hit_tokens: 300,
          prompt_tokens_details: { cached_tokens: 300 },
          cache_creation_input_tokens: 100,
        },
      },
      inputIncludesCache: true,
      input: 600,
      cacheRead: 300,
      cacheCreation: 100,
    },
    {
      name: "Responses input details",
      format: "openai-responses",
      response: { usage: { input_tokens: 1000, output_tokens: 20, input_tokens_details: { cached_tokens: 300 } } },
      inputIncludesCache: true,
      input: 700,
      cacheRead: 300,
      cacheCreation: 0,
    },
    {
      name: "Anthropic cache-exclusive input",
      format: "anthropic",
      response: {
        usage: { input_tokens: 700, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 100 },
      },
      inputIncludesCache: false,
      input: 700,
      cacheRead: 300,
      cacheCreation: 100,
    },
    {
      name: "Gemini usage metadata",
      format: "gemini",
      response: { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 20, cachedContentTokenCount: 300 } },
      inputIncludesCache: true,
      input: 700,
      cacheRead: 300,
      cacheCreation: 0,
    },
    {
      name: "fully cached input",
      format: "openai-chat-completions",
      response: {
        usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 1000 } },
      },
      inputIncludesCache: true,
      input: 0,
      cacheRead: 1000,
      cacheCreation: 0,
    },
    {
      name: "explicit cache miss",
      format: "openai-chat-completions",
      response: { usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } } },
      inputIncludesCache: true,
      input: 1000,
      cacheRead: 0,
      cacheCreation: 0,
    },
    {
      name: "explicit zero usage",
      format: "openai-chat-completions",
      response: { usage: { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } } },
      inputIncludesCache: true,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheCreation: 0,
    },
  ])("settles $name from a multimodal response", async (testCase) => {
    const relayToken = createRelayToken();
    relayToken.channel.inputTokensIncludeCacheRead = testCase.inputIncludesCache;
    relayToken.channel.allowedFormats = testCase.format;
    relayToken.channel.anthropicUpstreamUrl = "https://primary.example.com";
    relayToken.channel.anthropicUpstreamApiKey = "anthropic-fixture-key";
    relayToken.channel.geminiUpstreamUrl = "https://primary.example.com";
    relayToken.channel.geminiUpstreamApiKey = "gemini-fixture-key";
    const { service, usageChargeService, modelPricingService } = createService();
    const [pricing] = await modelPricingService.getModelPricing();
    modelPricingService.getModelPricing.mockResolvedValue([{ ...pricing!, supportedFormats: testCase.format }]);
    const req = createMultipartImageRequest(Buffer.alloc(0));
    req.headers = { "content-type": "application/json" };
    req.body = {
      model: "gpt-image-1",
      messages: [
        { role: "user", content: [{ type: "image_url", image_url: { url: "https://images.example.com/a.png" } }] },
      ],
    };
    req.path = "/relay/proxy/v1/chat/completions";
    if (testCase.format === "openai-responses") {
      req.path = "/relay/proxy/v1/responses";
      req.body = {
        model: "gpt-image-1",
        input: [{ type: "input_image", image_url: "https://images.example.com/a.png" }],
      };
    } else if (testCase.format === "anthropic") {
      req.path = "/relay/proxy/v1/messages";
      req.body.messages[0].content = [
        { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1hZ2U=" } },
      ];
    } else if (testCase.format === "gemini") {
      req.path = "/relay/proxy/v1beta/models/gpt-image-1:generateContent";
      req.body = { contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } }] }] };
    }
    req.originalUrl = req.path;
    const { res, chunks } = createResponseCapture();
    const upstreamBody = Buffer.from(JSON.stringify(testCase.response));
    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
      data: Readable.from([upstreamBody]),
    });

    await service.forwardRequest(relayToken, req, res);

    const outputTokens = testCase.output ?? 20;
    expect(Buffer.concat(chunks)).toEqual(upstreamBody);
    expect(usageChargeService.chargeUsage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        requestTokens: testCase.input,
        responseTokens: outputTokens,
        totalTokens: testCase.input + outputTokens,
        cacheReadTokens: testCase.cacheRead,
        cacheCreationTokens: testCase.cacheCreation,
        contextTokens: testCase.input + testCase.cacheRead + testCase.cacheCreation,
      }),
    );
  });

  it.each([undefined, {}, { prompt_tokens: "invalid", completion_tokens: null }])(
    "estimates usage when the image response has no usable statistics (%j)",
    async (usage) => {
      const req = createMultipartImageRequest(Buffer.from("synthetic multipart image fixture"));
      const { res, chunks } = createResponseCapture();
      const { service, usageChargeService } = createService();
      const upstreamBody = Buffer.from(JSON.stringify({ data: [{ b64_json: "aW1hZ2U=" }], usage }));
      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        data: Readable.from([upstreamBody]),
      });

      await (service as any).forwardImageRequest({
        relayToken: createRelayToken(),
        req,
        res,
        upstreamUrl: "https://primary.example.com/v1/images/edits",
        headers: req.headers,
        convertedBody: req.body,
        selectedModelName: "Image channel pricing",
        selectedModelId: "gpt-image-1",
        selectedRateConfig: { input: 0.001, output: 0.002 },
        globalMultiplier: 1,
        relayGlobalMultiplier: 1,
        channelMultiplier: 1,
        executionChannelId: "channel-primary",
        displayChannelId: "channel-primary",
        displayChannelName: "Primary",
        channelId: "channel-primary",
        monthlyPassCoverageAt: new Date(),
        timeoutMs: 30000,
        maxBodyBytes: 1024,
        allowRetryBeforeResponse: false,
        retryStatusCodes: [],
        inputTokensIncludeCacheRead: true,
      });

      expect(Buffer.concat(chunks)).toEqual(upstreamBody);
      expect(usageChargeService.chargeUsage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          requestTokens: Math.ceil(req.body.length / 4),
          responseTokens: Math.ceil(upstreamBody.length / 4),
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
        }),
      );
    },
  );

  it("normalizes multiple legacy image fields and preserves multipart file data", async () => {
    const relayToken = createRelayToken();
    const multipartBody = Buffer.from(
      [
        "------test-boundary",
        'Content-Disposition: form-data; name="model"',
        "",
        "gpt-image-1",
        "------test-boundary",
        'Content-Disposition: form-data; name="image"; filename="cat.png"',
        "Content-Type: image/png",
        "",
        "fake-image-one",
        "------test-boundary",
        'Content-Disposition: form-data; name="image"; filename="dog.png"',
        "Content-Type: image/png",
        "",
        "fake-image-two",
        "------test-boundary",
        'Content-Disposition: form-data; name="image"; filename="bird.png"',
        "Content-Type: image/png",
        "",
        "fake-image-three",
        "------test-boundary",
        'Content-Disposition: form-data; name="mask"; filename="mask.png"',
        "Content-Type: image/png",
        "",
        "fake-mask",
        "------test-boundary--",
        "",
      ].join("\r\n"),
      "utf8",
    );
    const req = createMultipartImageRequest(multipartBody);
    req.query = { trace: "image-fixture", key: "sk-rlt-caller-fixture", access_token: "fixture-caller-token" };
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

    const { service, usageChargeService, relayTokenRepo } = createService();
    const upstreamBody = Buffer.from(
      JSON.stringify({
        data: [{ b64_json: "abc123" }],
        usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150, input_tokens_details: { cached_tokens: 80 } },
      }),
    );

    axiosMock.mockResolvedValueOnce({
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-length": String(upstreamBody.length),
      },
      data: Readable.from([upstreamBody]),
    });

    const result = await service.forwardRequest(relayToken, req, res);

    expect(result.status).toBe(200);
    expect(Buffer.concat(responseChunks).toString("utf8")).toBe(upstreamBody.toString("utf8"));
    expect(axiosMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://primary.example.com/v1/images/edits",
        params: { trace: "image-fixture" },
        responseType: "stream",
        data: expect.any(Buffer),
      }),
    );
    const axiosConfig = axiosMock.mock.calls[0][0] as any;
    const forwardedBody = axiosConfig.data as Buffer;
    expect(forwardedBody).not.toBe(multipartBody);
    expect(forwardedBody.toString("utf8")).toContain('name="model"\r\n\r\ngpt-image-1\r\n');
    expect(forwardedBody.toString("utf8")).not.toContain("Image channel pricing");
    expect(forwardedBody.toString("utf8").match(/name="image\[\]"/g)).toHaveLength(3);
    expect(forwardedBody.toString("utf8")).toContain('name="mask"; filename="mask.png"');
    expect(forwardedBody.toString("utf8")).toContain("fake-image-one");
    expect(forwardedBody.toString("utf8")).toContain("fake-image-two");
    expect(forwardedBody.toString("utf8")).toContain("fake-image-three");
    expect(axiosConfig.headers["Content-Length"]).toBe(forwardedBody.length);
    expect(axiosConfig.headers).toMatchObject({
      "content-type": "multipart/form-data; boundary=----test-boundary",
      "openai-beta": "images=fixture",
      "openai-project": "proj-fixture",
      "x-client-request-id": "image-fixture",
      Authorization: "Bearer channel-primary-key",
    });
    expect(axiosConfig.headers).not.toHaveProperty("cookie");
    expect(usageChargeService.chargeUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        relayTokenId: "token-1",
        channelId: "channel-primary",
        modelId: "gpt-image-1",
        modelName: "Image channel pricing",
        isStreaming: false,
        requestTokens: 120,
        responseTokens: 30,
        totalTokens: 150,
        cacheReadTokens: 80,
      }),
    );
    expect(relayTokenRepo.updateChannelConfigUsage).toHaveBeenCalledWith({
      relayTokenId: "token-1",
      channelId: "channel-primary",
      success: true,
    });
  });

  it("leaves standard and single-image multipart requests unchanged", () => {
    const { service } = createService();
    const normalize = (body: Buffer) =>
      (service as any).normalizeOpenAIImageEditsMultipartBody(
        body,
        "openai",
        "/relay/proxy/v1/images/edits",
        "multipart/form-data; boundary=----test-boundary",
      );
    const standardBody = Buffer.from(
      [
        "------test-boundary",
        'Content-Disposition: form-data; name="image[]"; filename="cat.png"',
        "",
        "standard-image",
        "------test-boundary",
        'Content-Disposition: form-data; name="image[]"; filename="dog.png"',
        "",
        "standard-image-two",
        "------test-boundary--",
        "",
      ].join("\r\n"),
    );
    const singleLegacyBody = Buffer.from(
      [
        "------test-boundary",
        'Content-Disposition: form-data; name="image"; filename="cat.png"',
        "",
        "single-image",
        "------test-boundary--",
        "",
      ].join("\r\n"),
    );

    expect(normalize(standardBody)).toBe(standardBody);
    expect(normalize(singleLegacyBody)).toBe(singleLegacyBody);
  });

  it("rewrites the multipart model field when a mapped upstream model is selected", () => {
    const { service } = createService();
    const body = Buffer.from(
      [
        "------test-boundary",
        'Content-Disposition: form-data; name="model"',
        "",
        "customer-image",
        "------test-boundary",
        'Content-Disposition: form-data; name="image"; filename="cat.png"',
        "Content-Type: image/png",
        "",
        "fake-image",
        "------test-boundary--",
        "",
      ].join("\r\n"),
    );

    const rewritten = (service as any).normalizeOpenAIImageEditsMultipartBody(
      body,
      "openai",
      "/relay/proxy/v1/images/edits",
      "multipart/form-data; boundary=----test-boundary",
      "gpt-image-1",
    ) as Buffer;

    expect(rewritten.toString("utf8")).toContain("\r\n\r\ngpt-image-1\r\n------test-boundary");
    expect(rewritten.toString("utf8")).not.toContain("customer-image");
  });

  it("rejects mapped multipart requests that cannot be safely parsed", () => {
    const { service } = createService();
    expect(() =>
      (service as any).normalizeOpenAIImageEditsMultipartBody(
        Buffer.from("------test-boundary\r\ninvalid"),
        "openai",
        "/relay/proxy/v1/images/edits",
        "multipart/form-data; boundary=----test-boundary",
        "gpt-image-1",
      ),
    ).toThrow("Unable to safely rewrite multipart model field");
  });

  it.each([undefined, "10"])(
    "rejects oversized image responses before returning 200 or charging (content-length=%s)",
    async (contentLength) => {
      const relayToken = createRelayToken();
      const req = createMultipartImageRequest(
        Buffer.from(
          [
            "------test-boundary",
            'Content-Disposition: form-data; name="model"',
            "",
            "gpt-image-1",
            "------test-boundary--",
            "",
          ].join("\r\n"),
          "utf8",
        ),
      );
      const res = new Writable({
        write(_chunk, _encoding, callback) {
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

      axiosMock.mockResolvedValueOnce({
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          ...(contentLength ? { "content-length": contentLength } : {}),
        },
        data: Readable.from([Buffer.from("12345"), Buffer.from("67890")]),
      });

      await expect(
        (service as any).forwardImageRequest(
          relayToken,
          req,
          res,
          "https://primary.example.com/v1/images/edits",
          {
            Authorization: "Bearer channel-primary-key",
            "content-type": req.headers["content-type"],
          },
          {
            pricingType: "token-based",
            input: 0.000001,
            output: 0.000002,
            multiplier: 1,
            cacheCreationMultiplier: 1.25,
            cacheReadMultiplier: 0.1,
          },
          "gpt-image-1",
          "gpt-image-1",
          1,
          1,
          undefined,
          req.body,
          1,
          1,
          "channel-primary",
          "channel-primary",
          "Primary",
          "channel-primary",
          new Date("2026-01-01T00:00:00.000Z"),
          30000,
          8,
          false,
          [],
          true,
        ),
      ).rejects.toBeInstanceOf(PayloadTooLargeError);

      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.headersSent).toBe(false);
      expect(usageChargeService.chargeUsage).not.toHaveBeenCalled();
    },
  );
});
