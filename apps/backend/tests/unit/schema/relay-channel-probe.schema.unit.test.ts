import { describe, expect, it } from "vitest";
import {
  applyRelayChannelProbeRunsBodySchema,
  copyRelayChannelProbeProfileBodySchema,
  createRelayChannelProbeRunBodySchema,
  createRelayChannelProbeRunsBodySchema,
  relayChannelProbeLatestRunsBodySchema,
  upsertRelayChannelProbeProfileBodySchema,
  saveRelayChannelProbeAccountBodySchema,
  configureRelayChannelProbeTargetsBodySchema,
  bindRelayChannelProbeAccountsBodySchema,
} from "../../../src/api/schema/relay/relay-channel-probe.schema";

const validProfile = {
  enabled: true,
  probeFormat: "openai" as const,
  probeModel: "gpt-test",
  probePayload: { messages: [{ role: "user", content: "ping" }] },
  workflow: [
    { name: "balance", method: "GET" as const, url: "https://api.example.com/balance", balancePath: "data.balance" },
  ],
};

describe("relay channel probe schemas", () => {
  it("accepts only static key fields and explicit canonical HTTPS origins", () => {
    const body = {
      credentialSource: "static",
      name: "Pool",
      staticAccessToken: "fixture-static-key",
      sessionAllowedOrigins: ["https://panel.example.test:8443"],
    };
    const parse = (input: Record<string, unknown>) => saveRelayChannelProbeAccountBodySchema.safeParse(input).success;
    expect(parse(body)).toBe(true);
    expect(parse({ ...body, staticAccessToken: undefined, expectedRevision: "a".repeat(64) })).toBe(true);
    expect(parse({ ...body, loginWorkflow: { method: "GET", url: "https://panel.example.test" } })).toBe(false);
    expect(parse({ ...body, staticAccessToken: "fixture-key\r\nheader" })).toBe(false);
    for (const origin of [
      "http://panel.example.test",
      "https://panel.example.test/path",
      "https://user@panel.example.test",
      "*",
    ])
      expect(parse({ ...body, sessionAllowedOrigins: [origin] })).toBe(false);
    expect(parse({ ...body, sessionAllowedOrigins: [] })).toBe(false);
  });

  it("accepts the persisted OpenAI chat completions probe format", () => {
    const result = upsertRelayChannelProbeProfileBodySchema.safeParse({
      ...validProfile,
      probeFormat: "openai-chat-completions",
    });

    expect(result.success).toBe(true);
  });

  it("accepts a bounded workflow with exactly one balance field", () => {
    const result = upsertRelayChannelProbeProfileBodySchema.safeParse({
      ...validProfile,
      upstreamBalanceDivisor: 1_000_000,
      probeGroup: "codeflow-main",
      preventCache: false,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.upstreamBalanceDivisor).toBe(1_000_000);
      expect(result.data.probeGroup).toBe("codeflow-main");
      expect(result.data.preventCache).toBe(false);
    }
  });

  it("accepts the opt-in strict calibration validation setting", () => {
    const result = upsertRelayChannelProbeProfileBodySchema.safeParse({
      ...validProfile,
      strictCalibrationValidation: true,
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.strictCalibrationValidation).toBe(true);
  });

  it("rejects an invalid balance divisor or oversized probe group", () => {
    expect(
      upsertRelayChannelProbeProfileBodySchema.safeParse({ ...validProfile, upstreamBalanceDivisor: 0 }).success,
    ).toBe(false);
    expect(
      upsertRelayChannelProbeProfileBodySchema.safeParse({ ...validProfile, probeGroup: "x".repeat(81) }).success,
    ).toBe(false);
  });

  it("uses the persisted six-decimal balance resolution floor", () => {
    expect(
      upsertRelayChannelProbeProfileBodySchema.safeParse({
        ...validProfile,
        balanceSettlementTolerance: 0.000001,
      }).success,
    ).toBe(true);
    expect(
      upsertRelayChannelProbeProfileBodySchema.safeParse({
        ...validProfile,
        balanceSettlementTolerance: 0.0000001,
      }).success,
    ).toBe(false);
    expect(
      upsertRelayChannelProbeProfileBodySchema.safeParse({
        ...validProfile,
        balanceSettlementTolerance: 0.0000015,
      }).success,
    ).toBe(false);
  });

  it("rejects profiles without exactly one balance field", () => {
    expect(upsertRelayChannelProbeProfileBodySchema.safeParse({ ...validProfile, workflow: [] }).success).toBe(false);
    expect(
      upsertRelayChannelProbeProfileBodySchema.safeParse({
        ...validProfile,
        workflow: [validProfile.workflow[0], { ...validProfile.workflow[0], name: "again" }],
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate run applications", () => {
    expect(applyRelayChannelProbeRunsBodySchema.safeParse({ runIds: ["run-1", "run-1"] }).success).toBe(false);
  });

  it("accepts an explicit large-change override only as a boolean", () => {
    expect(applyRelayChannelProbeRunsBodySchema.safeParse({ runIds: ["run-1"], forceLargeChange: true }).success).toBe(
      true,
    );
    expect(
      applyRelayChannelProbeRunsBodySchema.safeParse({ runIds: ["run-1"], forceLargeChange: "true" }).success,
    ).toBe(false);
  });

  it("accepts the explicit override for unsupported cache-buster payloads", () => {
    expect(createRelayChannelProbeRunBodySchema.safeParse({ forceWithoutCacheBuster: true }).success).toBe(true);
    expect(
      createRelayChannelProbeRunsBodySchema.safeParse({
        channelIds: ["channel-a", "channel-b"],
        forceWithoutCacheBuster: true,
      }).success,
    ).toBe(true);
  });

  it("accepts member credentials and explicit pooled-member targets without changing legacy batches", () => {
    expect(
      upsertRelayChannelProbeProfileBodySchema.safeParse({
        ...validProfile,
        memberCredentials: { "member-a": { token: "secret-value" } },
      }).success,
    ).toBe(true);
    expect(
      createRelayChannelProbeRunsBodySchema.safeParse({
        targets: [{ channelId: "pool-a", memberChannelId: "member-a" }],
      }).success,
    ).toBe(true);
    expect(createRelayChannelProbeRunsBodySchema.safeParse({ channelIds: ["standalone-a"] }).success).toBe(true);
  });

  it("accepts bounded unique latest-run refresh targets", () => {
    expect(
      relayChannelProbeLatestRunsBodySchema.safeParse({
        targets: [{ channelId: "standalone-a" }, { channelId: "pool-a", memberChannelId: "member-a" }],
      }).success,
    ).toBe(true);
    expect(
      relayChannelProbeLatestRunsBodySchema.safeParse({
        targets: [
          { channelId: "pool-a", memberChannelId: "member-a" },
          { channelId: "pool-a", memberChannelId: "member-a" },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate member targets and requests without a target", () => {
    expect(
      createRelayChannelProbeRunsBodySchema.safeParse({
        targets: [
          { channelId: "pool-a", memberChannelId: "member-a" },
          { channelId: "pool-a", memberChannelId: "member-a" },
        ],
      }).success,
    ).toBe(false);
    expect(createRelayChannelProbeRunsBodySchema.safeParse({}).success).toBe(false);
  });

  it("accepts bounded profile copy targets but rejects copying onto the source", () => {
    expect(
      copyRelayChannelProbeProfileBodySchema.safeParse({
        sourceChannelId: "source",
        targetChannelIds: ["target-a", "target-b"],
        overwriteExisting: true,
      }).success,
    ).toBe(true);
    expect(
      copyRelayChannelProbeProfileBodySchema.safeParse({
        sourceChannelId: "source",
        targetChannelIds: ["source"],
      }).success,
    ).toBe(false);
  });
});

describe("probe account and per-member configuration schemas", () => {
  const account = {
    name: "shared account",
    loginWorkflow: {
      method: "POST",
      url: "https://example.com/session",
      body: { password: "{{password}}" },
    },
    tokenPath: "data.token",
    expiresPath: "data.expires_in",
    expiresMode: "seconds",
    fallbackTtlSeconds: 1800,
    minLoginIntervalSeconds: 300,
    credentials: { password: "private" },
  };
  it("accepts session expiry and bounded per-account login cooldown", () => {
    expect(saveRelayChannelProbeAccountBodySchema.safeParse(account).success).toBe(true);
    expect(saveRelayChannelProbeAccountBodySchema.safeParse({ ...account, minLoginIntervalSeconds: 0 }).success).toBe(
      false,
    );
    expect(saveRelayChannelProbeAccountBodySchema.safeParse({ ...account, expiresMode: undefined }).success).toBe(
      false,
    );
  });
  it.each([
    [{ ...account, tokenField: "missing", sessionFields: [] }, "relayChannelProbe.accountSessionConfigurationInvalid"],
    [
      { ...account, credentialUpdates: { password: "replacement" } },
      "relayChannelProbe.accountEditConfigurationInvalid",
    ],
  ])("describes invalid panel account configuration without exposing credentials", (input, messageKey) => {
    const result = saveRelayChannelProbeAccountBodySchema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues).toContainEqual(expect.objectContaining({ code: "custom", params: { messageKey } }));
  });
  it("allows per-target formats, models and groups but rejects duplicate members", () => {
    const target = {
      channelId: "pool",
      memberChannelId: "member",
      probeFormat: "anthropic",
      probeModel: "claude",
      probePayload: { messages: [] },
      probeGroup: "shared-login",
    };
    expect(
      configureRelayChannelProbeTargetsBodySchema.safeParse({ sourceChannelId: "source", targets: [target] }).success,
    ).toBe(true);
    expect(configureRelayChannelProbeTargetsBodySchema.safeParse({ targets: [target, target] }).success).toBe(false);
    expect(
      bindRelayChannelProbeAccountsBodySchema.safeParse({
        targets: [{ channelId: "pool", memberChannelId: "member", accountId: null }],
      }).success,
    ).toBe(true);
  });
  it("rejects duplicate account-binding targets even when the accounts differ", () => {
    expect(
      bindRelayChannelProbeAccountsBodySchema.safeParse({
        targets: [
          { channelId: "channel", accountId: "first" },
          { channelId: "channel", accountId: null },
        ],
      }).success,
    ).toBe(false);
    expect(
      bindRelayChannelProbeAccountsBodySchema.safeParse({
        targets: [
          { channelId: "pool", memberChannelId: "first", accountId: "shared" },
          { channelId: "pool", memberChannelId: "second", accountId: "shared" },
        ],
      }).success,
    ).toBe(true);
  });
});
