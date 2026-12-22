import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/services/system/platform-configuration-iam.service", () => ({
  PlatformConfigurationIamService: { getInstance: vi.fn() },
}));
import { setRelayConfigBodySchema, setSocialAuthConfigBodySchema } from "@/api/schema/system/config.schema";
import { ConfigService } from "@/services/system/config.service";
import { env } from "@/config/env";
import { CONFIG_KEYS } from "@/constant/config-keys";
import {
  RELAY_CONFIGURATION_KEYS,
  RELAY_PROXY_CONFIGURATION_KEYS,
  SOCIAL_AUTH_CONFIGURATION_KEYS,
  CAPTCHA_CONFIGURATION_KEYS,
  IP_BAN_CONFIGURATION_KEYS,
} from "@/constant/config-keysets";
import { Permission, SERVER_CONFIG_SECRET_PLACEHOLDER } from "@quyan/shared";
import { AIResourceConfigService } from "@/services/infrastructure/ai-resource-config.service";
import { AI_RESOURCE_DEFAULTS } from "@/config/ai-resource-policy";
import type { TypedRequest } from "@/types/express";
const originalMode = env.security.iamAuthorizationMode;
const originalSocialFrontendBaseUrl = env.auth.social.frontendBaseUrl;
const originalAndroidAppLinkOrigin = env.auth.social.androidAppLinkOrigin;
let service: ConfigService, iam: any, repo: any, permissions: any, audit: any, request: TypedRequest;
beforeEach(() => {
  env.security.iamAuthorizationMode = "enforce";
  env.auth.social.frontendBaseUrl = "https://auth.qysyw.test";
  env.auth.social.androidAppLinkOrigin = "https://auth.qysyw.test";
  iam = {
    list: vi.fn().mockResolvedValue({ configs: { [CONFIG_KEYS.SMTP.HOST]: "mail" }, aiResourcesAllowed: false }),
    prepareUpdate: vi.fn().mockResolvedValue({ action: "quyan:system:UpdateConfigurations" }),
    prepareRead: vi.fn().mockResolvedValue({ action: "quyan:system:ListConfigurations" }),
    recheck: vi.fn(),
    update: vi
      .fn()
      .mockImplementation(async (values: any) =>
        Object.entries(values).map(([key, value]) => ({ key, value, updateTime: new Date(0) })),
      ),
  };
  repo = { findAll: vi.fn().mockResolvedValue([]), upsert: vi.fn().mockResolvedValue({ updateTime: new Date(0) }) };
  permissions = { checkUserPermissions: vi.fn().mockResolvedValue({ hasPermission: true }) };
  audit = { logOperation: vi.fn() };
  service = new (ConfigService as unknown as new (...args: any[]) => ConfigService)(audit, repo, iam, permissions);
  request = {
    user: { userId: "actor" },
    authContext: { principalUserId: "actor", accountOwnerId: "owner", roleSessionId: "session", assumedRoleId: "role" },
    headers: {},
    ip: "192.0.2.1",
  } as unknown as TypedRequest;
});
afterEach(() => {
  env.security.iamAuthorizationMode = originalMode;
  env.auth.social.frontendBaseUrl = originalSocialFrontendBaseUrl;
  env.auth.social.androidAppLinkOrigin = originalAndroidAppLinkOrigin;
  AIResourceConfigService.getInstance().apply(structuredClone(AI_RESOURCE_DEFAULTS));
  vi.restoreAllMocks();
});
describe("managed configuration mode bridge", () => {
  it("validates system header policy before any generic configuration write", async () => {
    const invalid = {
      [CONFIG_KEYS.RELAY.REQUEST_HEADER_POLICY]: JSON.stringify({ mode: "blacklist", allowlist: [], blocklist: ["*"] }),
    };
    await expect(service.setManagedConfigs(invalid, "actor", request)).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.setMultiple({ [CONFIG_KEYS.SMTP.HOST]: "fixture", ...invalid })).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(iam.update).not.toHaveBeenCalled();
    expect(repo.upsert).not.toHaveBeenCalled();
    const valid = {
      [CONFIG_KEYS.RELAY.REQUEST_HEADER_POLICY]: JSON.stringify({
        mode: "blacklist",
        allowlist: [],
        blocklist: ["x-debug"],
      }),
    };
    await service.setManagedConfigs(valid, "actor", request);
    expect(iam.prepareUpdate).toHaveBeenCalledWith([CONFIG_KEYS.RELAY.REQUEST_HEADER_POLICY], "actor", request);
    expect(iam.update).toHaveBeenCalledWith(valid, expect.anything());
  });
  it("defaults missing system policy without writing, and fails closed for corrupted stored data", async () => {
    repo.findByKey = vi.fn().mockResolvedValue(null);
    expect(await service.getRelayRequestHeaderPolicy()).toEqual({ mode: "whitelist", allowlist: [], blocklist: [] });
    repo.findByKey.mockResolvedValue({
      value: JSON.stringify({ mode: "blacklist", allowlist: [], blocklist: [" X-Debug "] }),
    });
    expect(await service.getRelayRequestHeaderPolicy()).toEqual({
      mode: "blacklist",
      allowlist: [],
      blocklist: ["x-debug"],
    });
    repo.findByKey.mockResolvedValue({ value: "invalid-json" });
    await expect(service.getRelayRequestHeaderPolicy()).rejects.toMatchObject({ statusCode: 400 });
    expect(repo.upsert).not.toHaveBeenCalled();
  });
  it("normalizes system policy and preserves legacy clients that omit it", () => {
    const base = {
      upstreamUrl: "",
      upstreamApiKey: "",
      allowedModels: "",
      customKeyEnabled: true,
      customKeyMaxTokensPerUser: 3,
      customKeyCreateLimitWindowMinutes: 10,
      customKeyCreateLimitMaxCount: 5,
    };
    expect(setRelayConfigBodySchema.parse(base)).not.toHaveProperty("requestHeaderPolicy");
    expect(
      setRelayConfigBodySchema.parse({
        ...base,
        requestHeaderPolicy: { mode: "blacklist", allowlist: ["X-Sdk"], blocklist: [" X-Debug ", "x-debug"] },
      }).requestHeaderPolicy,
    ).toEqual({ mode: "blacklist", allowlist: ["x-sdk"], blocklist: ["x-debug"] });
    for (const mode of ["inherit", "all", true, null])
      expect(
        setRelayConfigBodySchema.safeParse({ ...base, requestHeaderPolicy: { mode, allowlist: [], blocklist: [] } })
          .success,
      ).toBe(false);
  });
  it("uses the authorized list and never reads the legacy raw config table", async () => {
    expect(await service.getManagedConfigs(request)).toMatchObject({
      configs: { [CONFIG_KEYS.SMTP.HOST]: "mail" },
      aiResourcesAllowed: false,
    });
    expect(repo.findAll).not.toHaveBeenCalled();
    iam.list.mockRejectedValue(new Error("fixture platform deny"));
    await expect(service.getManagedConfigs(request)).rejects.toThrow("fixture platform deny");
    expect(repo.findAll).not.toHaveBeenCalled();
  });
  it("writes one authorized batch and audits key names only", async () => {
    await service.setManagedConfigs({ [CONFIG_KEYS.SMTP.HOST]: "mail" }, "actor", request);
    expect(iam.prepareUpdate).toHaveBeenCalledWith([CONFIG_KEYS.SMTP.HOST], "actor", request);
    expect(iam.update).toHaveBeenCalledTimes(1);
    expect(repo.upsert).not.toHaveBeenCalled();
    expect(audit.logOperation.mock.calls[0][0].changes).toEqual({ keys: [CONFIG_KEYS.SMTP.HOST] });
  });
  it("never stores display markers or plaintext support credentials", async () => {
    await expect(
      service.setManagedConfigs({ [CONFIG_KEYS.SMTP.PASSWORD]: SERVER_CONFIG_SECRET_PLACEHOLDER }, "actor", request),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      service.setManagedConfigs({ [CONFIG_KEYS.SUPPORT_AI.API_KEY]: "fixture-plaintext" }, "actor", request),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(iam.update).not.toHaveBeenCalled();
    expect(repo.upsert).not.toHaveBeenCalled();
  });
  it("publishes AI capacity settings only after a successful guarded commit", async () => {
    const settings = structuredClone(AI_RESOURCE_DEFAULTS);
    settings.aiResources.maxActiveRequests += 1;
    const apply = vi.spyOn(AIResourceConfigService.getInstance(), "apply");
    iam.update.mockRejectedValueOnce(new Error("fixture final deny"));
    await expect(
      service.setManagedConfigs({ [CONFIG_KEYS.AI_RESOURCES]: JSON.stringify(settings) }, "actor", request),
    ).rejects.toThrow("fixture final deny");
    expect(apply).not.toHaveBeenCalled();
    await service.setManagedConfigs({ [CONFIG_KEYS.AI_RESOURCES]: JSON.stringify(settings) }, "actor", request);
    expect(apply).toHaveBeenCalledWith(settings, new Date(0).toISOString());
  });
  it("rejects invalid forwarding settings before persistence and enforces key-scoped authorization", async () => {
    const settings = structuredClone(AI_RESOURCE_DEFAULTS);
    settings.relay.resourceGuard.downstreamIdleTimeoutMs = 0;
    await expect(
      service.setManagedConfigs({ [CONFIG_KEYS.AI_RESOURCES]: JSON.stringify(settings) }, "actor", request),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(iam.update).not.toHaveBeenCalled();
    settings.relay.resourceGuard.downstreamIdleTimeoutMs = 900000;
    iam.prepareUpdate.mockRejectedValueOnce(new Error("fixture denied ai.resources"));
    await expect(
      service.setManagedConfigs({ [CONFIG_KEYS.AI_RESOURCES]: JSON.stringify(settings) }, "actor", request),
    ).rejects.toThrow("fixture denied ai.resources");
    expect(iam.update).not.toHaveBeenCalled();
    expect(repo.upsert).not.toHaveBeenCalled();
  });
  it("shadow preserves current-role legacy checks and executes one old write", async () => {
    env.security.iamAuthorizationMode = "shadow";
    iam.prepareUpdate.mockRejectedValue(new Error("fixture shadow deny"));
    await service.setManagedConfigs({ [CONFIG_KEYS.SMTP.HOST]: "mail" }, "actor", request);
    expect(permissions.checkUserPermissions).toHaveBeenCalledWith("actor", [Permission.SYSTEM_CONFIG], {
      assumedRoleSessionId: "session",
    });
    expect(repo.upsert).toHaveBeenCalledTimes(1);
    expect(iam.update).not.toHaveBeenCalled();
    permissions.checkUserPermissions.mockResolvedValue({ hasPermission: false });
    await expect(service.getManagedConfigs(request)).rejects.toMatchObject({ statusCode: 403 });
  });
  it("masks typed configuration secrets and rechecks the complete read before returning", async () => {
    const read = vi.fn().mockResolvedValue({
      host: "mail",
      password: "fixture-secret",
      github: { clientSecret: "fixture-nested-secret" },
      maxOutputTokens: 2048,
    });
    const result = await service.getManagedConfiguration(Object.values(CONFIG_KEYS.SMTP), request, read);
    expect(result).toEqual({
      host: "mail",
      password: SERVER_CONFIG_SECRET_PLACEHOLDER,
      github: { clientSecret: SERVER_CONFIG_SECRET_PLACEHOLDER },
      maxOutputTokens: 2048,
    });
    expect(iam.prepareRead).toHaveBeenCalledWith(Object.values(CONFIG_KEYS.SMTP), request);
    expect(iam.recheck).toHaveBeenCalled();
    iam.recheck.mockRejectedValue(new Error("fixture stale configuration"));
    await expect(service.getManagedConfiguration(Object.values(CONFIG_KEYS.SMTP), request, read)).rejects.toThrow(
      "fixture stale configuration",
    );
    iam.prepareRead.mockRejectedValue(new Error("fixture read deny"));
    read.mockClear();
    await expect(service.getManagedConfiguration(Object.values(CONFIG_KEYS.SMTP), request, read)).rejects.toThrow(
      "fixture read deny",
    );
    expect(read).not.toHaveBeenCalled();
  });
  it("preserves masked SMTP credentials while still honoring explicit replacement or clear", async () => {
    await service.setManagedConfiguration(
      { [CONFIG_KEYS.SMTP.HOST]: "mail", [CONFIG_KEYS.SMTP.PASSWORD]: SERVER_CONFIG_SECRET_PLACEHOLDER },
      "actor",
      request,
    );
    expect(iam.prepareUpdate).toHaveBeenCalledWith([CONFIG_KEYS.SMTP.HOST], "actor", request);
    expect(iam.update.mock.calls[0][0]).toEqual({ [CONFIG_KEYS.SMTP.HOST]: "mail" });
    await service.setManagedConfiguration({ [CONFIG_KEYS.SMTP.PASSWORD]: "" }, "actor", request);
    expect(iam.update.mock.calls[1][0]).toEqual({ [CONFIG_KEYS.SMTP.PASSWORD]: "" });
  });
});

it("limits relay reads to the declared dependencies and preserves credential-bearing URL markers", async () => {
  repo.findByKeys = vi.fn().mockResolvedValue([
    { key: CONFIG_KEYS.RELAY.UPSTREAM_API_KEY, value: "fixture-key" },
    {
      key: CONFIG_KEYS.RELAY.UPSTREAM_PROXY_URL,
      value: "socks5h://fixture-user:fixture-password@proxy.example.test:1080",
    },
  ]);
  const config = await service.getManagedConfiguration(RELAY_CONFIGURATION_KEYS, request, () =>
    service.getRelayConfig(),
  );
  expect(config.upstreamApiKey).toBe(SERVER_CONFIG_SECRET_PLACEHOLDER);
  expect(repo.findByKeys).toHaveBeenCalledWith([...RELAY_CONFIGURATION_KEYS]);
  expect(RELAY_CONFIGURATION_KEYS).not.toContain(CONFIG_KEYS.RELAY.MODEL_RATES);
  const proxy = await service.getManagedConfiguration(RELAY_PROXY_CONFIGURATION_KEYS, request, () =>
    service.getRelayProxyConfig(),
  );
  expect(proxy.url).toBe(SERVER_CONFIG_SECRET_PLACEHOLDER);
  await service.setManagedConfiguration(
    { [CONFIG_KEYS.RELAY.UPSTREAM_PROXY_URL]: proxy.url, [CONFIG_KEYS.RELAY.UPSTREAM_PROXY_ENABLED]: "true" },
    "actor",
    request,
  );
  expect(iam.update).toHaveBeenCalledWith({ [CONFIG_KEYS.RELAY.UPSTREAM_PROXY_ENABLED]: "true" }, expect.anything());
  await service.setManagedConfiguration({ [CONFIG_KEYS.RELAY.UPSTREAM_PROXY_URL]: "" }, "actor", request);
  expect(iam.update).toHaveBeenLastCalledWith({ [CONFIG_KEYS.RELAY.UPSTREAM_PROXY_URL]: "" }, expect.anything());
});
it("redacts legacy configuration audits including social secrets and credential-bearing URLs", async () => {
  await service.set(CONFIG_KEYS.SOCIAL_AUTH.GITHUB.CLIENT_SECRET, "fixture-client-secret", "actor", request);
  await service.set(
    CONFIG_KEYS.RELAY.UPSTREAM_URL,
    "https://fixture-user:fixture-password@upstream.example.test",
    "actor",
    request,
  );
  for (const [entry] of audit.logOperation.mock.calls) expect(entry.changes.value).toBe("***");
});

it("preserves nested social credentials without widening a save and leaves internal readers usable", async () => {
  repo.findByKeys = vi.fn().mockResolvedValue([
    { key: CONFIG_KEYS.SOCIAL_AUTH.GITHUB.CLIENT_SECRET, value: "fixture-github-secret" },
    { key: CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.APP_SECRET, value: "fixture-wechat-secret" },
  ]);
  const social = await service.getManagedConfiguration(SOCIAL_AUTH_CONFIGURATION_KEYS, request, () =>
    service.getSocialAuthConfig(),
  );
  expect(social.github.clientSecret).toBe(SERVER_CONFIG_SECRET_PLACEHOLDER);
  expect(social.wechatOpen.appSecret).toBe(SERVER_CONFIG_SECRET_PLACEHOLDER);
  expect(social.androidAppLinkOrigin).toBe("https://auth.qysyw.test");
  expect(setSocialAuthConfigBodySchema.safeParse(social).success).toBe(true);
  await service.setManagedConfiguration(
    {
      [CONFIG_KEYS.SOCIAL_AUTH.GITHUB.CLIENT_SECRET]: social.github.clientSecret,
      [CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.APP_SECRET]: social.wechatOpen.appSecret,
      [CONFIG_KEYS.SOCIAL_AUTH.QR_LOGIN_ENABLED]: "false",
    },
    "actor",
    request,
  );
  expect(iam.update).toHaveBeenCalledWith({ [CONFIG_KEYS.SOCIAL_AUTH.QR_LOGIN_ENABLED]: "false" }, expect.anything());
  iam.prepareRead.mockClear();
  expect((await service.getSocialAuthConfig()).github.clientSecret).toBe("fixture-github-secret");
  await service.getCaptchaConfig();
  await service.getIpBanConfig();
  expect(iam.prepareRead).not.toHaveBeenCalled();
  expect(repo.findByKeys).toHaveBeenCalledWith([...CAPTCHA_CONFIGURATION_KEYS]);
  expect(repo.findByKeys).toHaveBeenCalledWith([...IP_BAN_CONFIGURATION_KEYS]);
  expect(IP_BAN_CONFIGURATION_KEYS).not.toContain(CONFIG_KEYS.IP_BAN.ERROR_WEIGHTS);
});
