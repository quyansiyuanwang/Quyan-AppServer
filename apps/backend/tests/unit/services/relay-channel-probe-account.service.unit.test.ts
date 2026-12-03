import { withProbeRunExecution } from "@/services/relay/relay-probe-execution-context";
import { assertSafeOutboundUrl } from "@/util/developer-outbound-url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RelayChannelProbeAccountService } from "@/services/relay/relay-channel-probe-account.service";

const { repository, redis, login } = vi.hoisted(() => ({
  repository: {
    find: vi.fn(),
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateConfiguration: vi.fn(),
    replaceLoginConfiguration: vi.fn(),
    delete: vi.fn(),
  },
  redis: {
    isRedisAvailable: vi.fn(),
    get: vi.fn(),
    set: vi.fn(),
    setIfNotExists: vi.fn(),
    deleteIfValueMatches: vi.fn(),
    delete: vi.fn(),
  },
  login: vi.fn(),
}));
vi.mock("@/services/relay/platform-relay-probe-account-read-iam.service", () => ({
  PlatformRelayProbeAccountReadIamService: {
    getInstance: () => ({ list: (_request: unknown, _map: unknown, legacy: () => Promise<unknown>) => legacy() }),
  },
}));
vi.mock("@/services/relay/relay-probe-account-editor-iam.service", () => ({
  RelayProbeAccountEditorIamService: {
    getInstance: () => ({
      read: (_id: string, _request: unknown, _project: unknown, legacy: () => Promise<unknown>) => legacy(),
    }),
  },
}));
vi.mock("@/services/relay/platform-relay-probe-account-refresh-iam.service", () => ({
  PlatformRelayProbeAccountRefreshIamService: {
    getInstance: () => ({ execute: (_id: string, _request: unknown, legacy: () => Promise<unknown>) => legacy() }),
  },
}));
vi.mock("@/services/relay/platform-relay-probe-account-create-iam.service", () => ({
  PlatformRelayProbeAccountCreateIamService: {
    getInstance: () => ({
      create: (_input: unknown, _encrypt: unknown, _request: unknown, legacy: () => Promise<unknown>) => legacy(),
    }),
  },
}));
vi.mock("@/services/relay/platform-relay-probe-account-update-iam.service", () => ({
  PlatformRelayProbeAccountUpdateIamService: {
    getInstance: () => ({
      update: (_id: string, _input: unknown, _encrypt: unknown, _request: unknown, legacy: () => Promise<unknown>) =>
        legacy(),
    }),
  },
}));
vi.mock("@/services/relay/platform-relay-probe-account-delete-iam.service", () => ({
  PlatformRelayProbeAccountDeleteIamService: {
    getInstance: () => ({ remove: (_id: string, _request: unknown, legacy: () => Promise<void>) => legacy() }),
  },
}));
vi.mock("@/store/system/server-config.repository", () => ({
  ServerConfigRepository: { getInstance: () => ({ findByKey: vi.fn(async () => null) }) },
}));
vi.mock("@/config/env", () => ({
  env: {
    runtime: { isTest: true, isDevelopment: false, logging: { disableConsoleLog: true } },
    relay: { channelProbe: { masterKey: "a".repeat(70) } },
  },
}));
vi.mock("@/store/relay/relay-channel-probe-account.repository", () => ({
  RelayChannelProbeAccountRepository: { getInstance: () => repository },
}));
vi.mock("@/services/infrastructure/redis.service", () => ({ RedisService: { getInstance: () => redis } }));
vi.mock("@/util/developer-outbound-url", () => ({
  assertSafeOutboundUrl: vi.fn(async (url: string) => ({
    url: new URL(url),
    httpAgent: { options: {}, destroy: vi.fn() },
    httpsAgent: { options: {}, destroy: vi.fn() },
  })),
}));
vi.mock("axios", async (importOriginal) => ({
  ...(await importOriginal<typeof import("axios")>()),
  default: { request: login, post: vi.fn(), isAxiosError: () => false },
}));
vi.mock("@/services/relay/relay-channel-probe-lock.service", () => ({
  RelayChannelProbeLockService: {
    getInstance: () => ({ withWrite: async (_key: string, operation: () => Promise<unknown>) => operation() }),
  },
}));

const accountRequest = {
  name: "upstream-a",
  loginWorkflow: {
    method: "POST" as const,
    url: "https://api.example.com/login",
    body: { username: "{{username}}", password: "{{password}}" },
  },
  tokenPath: "data.token",
  expiresPath: "data.expires_in",
  expiresMode: "seconds" as const,
  fallbackTtlSeconds: 1800,
  minLoginIntervalSeconds: 300,
  credentials: { username: "alice", password: "secret-value" },
};

describe("shared probe account login", () => {
  let account: Record<string, unknown>;
  const cache = new Map<string, string>();
  beforeEach(async () => {
    vi.clearAllMocks();
    cache.clear();
    account = {};
    repository.find.mockImplementation(async () => (account.id ? account : null));
    repository.list.mockImplementation(async () => (account.id ? [account] : []));
    repository.create.mockImplementation(
      async (data: Record<string, unknown>) =>
        (account = {
          id: "account-1",
          ...data,
          lastLoginAttemptAt: null,
          createTime: new Date(),
          updateTime: new Date(),
        }),
    );
    repository.update.mockImplementation(
      async (_id: string, data: Record<string, unknown>) => (account = { ...account, ...data }),
    );
    repository.replaceLoginConfiguration.mockImplementation(
      async (_id: string, data: Record<string, unknown>) => (account = { ...account, ...data }),
    );
    repository.updateConfiguration.mockImplementation(
      async (_id: string, data: Record<string, unknown>, previous: string) => {
        if (account.encryptedCredentials !== previous) throw new Error("fixture revision conflict");
        return (account = { ...account, ...data });
      },
    );
    redis.isRedisAvailable.mockReturnValue(true);
    redis.get.mockImplementation(async (key: string) => cache.get(key) ?? null);
    redis.set.mockImplementation(async (key: string, value: string) => {
      cache.set(key, value);
    });
    redis.setIfNotExists.mockImplementation(async (key: string, value: string) => {
      if (cache.has(key)) return false;
      cache.set(key, value);
      return true;
    });
    redis.deleteIfValueMatches.mockImplementation(async (key: string, value: string) => {
      if (cache.get(key) === value) cache.delete(key);
      return true;
    });
    redis.delete.mockImplementation(async (key: string) => {
      cache.delete(key);
      return 1;
    });
    login.mockResolvedValue({ data: { data: { token: "session-secret", expires_in: 900 } } });
    await RelayChannelProbeAccountService.getInstance().save(accountRequest);
  });

  it("converts and rotates one write-only key without logging in for either bound target", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    await service.getToken("account-1");
    const loginEditor = await service.getEditor("account-1");
    const input = {
      credentialSource: "static" as const,
      name: "Static",
      sessionAllowedOrigins: ["https://api.example.com"],
    };
    const first = await service.save(
      { ...input, staticAccessToken: "fixture-key-a", expectedRevision: loginEditor.revision },
      "account-1",
    );
    expect(first).toMatchObject({ id: "account-1", credentialSource: "static", cached: false, hasCredentials: true });
    expect(first).not.toHaveProperty("nextLoginAt");
    expect(cache.size).toBe(0);
    expect(account.lastLoginAttemptAt).toBeNull();
    const editor = await service.getEditor("account-1");
    expect(editor).not.toHaveProperty("loginWorkflow");
    expect(editor.sessionAllowedOrigins).toEqual(input.sessionAllowedOrigins);
    expect(JSON.stringify([first, editor, await service.list(), account])).not.toContain("fixture-key-a");
    expect(await service.configuredVariableNames("account-1")).toEqual(["accountToken"]);
    await expect(service.refresh("account-1")).rejects.toThrow();

    const targets = [{ accountId: first.id }, { accountId: first.id }];
    const readKeys = () =>
      Promise.all(
        targets.map(async ({ accountId }) => (await service.getStaticCredential(accountId))?.staticAccessToken),
      );
    expect(await readKeys()).toEqual(["fixture-key-a", "fixture-key-a"]);
    await service.save({ ...input, name: "Renamed", expectedRevision: editor.revision }, first.id);
    expect(await readKeys()).toEqual(["fixture-key-a", "fixture-key-a"]);
    await expect(
      service.save({ ...input, staticAccessToken: "fixture-stale", expectedRevision: editor.revision }, first.id),
    ).rejects.toMatchObject({ statusCode: 409 });
    const current = await service.getEditor(first.id);
    await service.save({ ...input, staticAccessToken: "fixture-key-b", expectedRevision: current.revision }, first.id);
    expect(await readKeys()).toEqual(["fixture-key-b", "fixture-key-b"]);
    expect(login).toHaveBeenCalledOnce();
    expect(cache.size).toBe(0);

    const switched = await service.getEditor(first.id);
    await expect(
      service.save({ ...accountRequest, credentials: undefined, expectedRevision: switched.revision }, first.id),
    ).rejects.toThrow();
    await service.save({ ...accountRequest, expectedRevision: switched.revision }, first.id);
    expect(await service.getStaticCredential(first.id)).toBeUndefined();
    expect(await service.getToken(first.id)).toBe("session-secret");
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("requires a key when creating or switching to a static account", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    const body = {
      credentialSource: "static" as const,
      name: "Static",
      sessionAllowedOrigins: ["https://api.example.com"],
    };
    await expect(service.save(body)).rejects.toThrow();
    const editor = await service.getEditor("account-1");
    await expect(service.save({ ...body, expectedRevision: editor.revision }, "account-1")).rejects.toThrow();
  });

  it("encrypts login requests and credentials and never returns tokens or secrets in account DTOs", async () => {
    expect(account).not.toHaveProperty("loginWorkflow");
    expect(JSON.stringify(account)).not.toContain("secret-value");
    expect(JSON.stringify(account)).not.toContain("static-secret");
    const service = RelayChannelProbeAccountService.getInstance();
    expect(await service.getToken("account-1")).toBe("session-secret");
    expect(await service.getToken("account-1")).toBe("session-secret");
    expect(login).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining("session:account-1"),
      expect.not.stringContaining("session-secret"),
      expect.any(Number),
    );
    expect(JSON.stringify(await service.list())).not.toContain("secret-value");
    expect(JSON.stringify(await service.list())).not.toContain("session-secret");
  });
  it("edits a saved account without disclosing its URL or replacing omitted credentials", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    const editor = await service.getEditor("account-1");
    expect(JSON.stringify(editor)).not.toContain("secret-value");
    expect(JSON.stringify(editor)).not.toContain("api.example.com");
    const update = {
      ...accountRequest,
      credentials: undefined,
      expectedRevision: editor.revision,
      retainedFields: editor.retainedFields,
      loginWorkflow: editor.loginWorkflow!,
      credentialUpdates: { password: "replacement-password" },
    };
    await service.save(update, "account-1");
    await service.getToken("account-1");
    expect(login).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://api.example.com/login",
        data: { username: "alice", password: "replacement-password" },
      }),
    );
    await expect(service.save(update, "account-1")).rejects.toMatchObject({ statusCode: 409 });
    expect(repository.updateConfiguration).toHaveBeenCalledOnce();
  });

  it("invalidates only the observed 401 session and respects cooldown on renewal", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    await service.getToken("account-1");
    await service.invalidateSession("account-1", "stale-observation");
    expect(await service.getToken("account-1")).toBe("session-secret");
    await service.invalidateSession("account-1", "session-secret");
    await expect(service.getToken("account-1")).rejects.toThrow();
    expect(login).toHaveBeenCalledTimes(1);
  });
  it("renews multiple panel session fields with the configured refresh request", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    await service.save(
      {
        ...accountRequest,
        sessionFields: [
          { name: "accessToken", source: "json", selector: "data.access_token", required: true },
          { name: "refreshToken", source: "json", selector: "data.refresh_token", required: false },
        ],
        tokenField: "accessToken",
        refreshTtlSeconds: 3600,
        refreshWorkflow: {
          method: "POST",
          url: "https://api.example.com/refresh",
          body: { token: "{{account.refreshToken}}" },
        },
      },
      "account-1",
    );
    login.mockResolvedValueOnce({
      data: { data: { access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 900 } },
    });
    expect(await service.getToken("account-1")).toBe("fixture-access");
    const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 901000);
    try {
      login.mockResolvedValueOnce({ data: { data: { access_token: "renewed-access", expires_in: 900 } } });
      const results = await Promise.all([service.getToken("account-1"), service.getToken("account-1")]);
      expect(results).toEqual(["renewed-access", "renewed-access"]);
      expect(login).toHaveBeenCalledTimes(2);
      expect(login).toHaveBeenLastCalledWith(
        expect.objectContaining({ url: "https://api.example.com/refresh", data: { token: "fixture-refresh" } }),
      );
    } finally {
      time.mockRestore();
    }
  });

  it("enforces cooldown when the cached session expires or disappears", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    await service.getToken("account-1");
    cache.delete("relay:probe-account:v1:session:account-1");
    await expect(service.getToken("account-1")).rejects.toThrow();
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("serializes two service instances through the same shared lock and session", async () => {
    let release!: (value: unknown) => void;
    login.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = new RelayChannelProbeAccountService().getToken("account-1");
    await vi.waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    const second = new RelayChannelProbeAccountService().getToken("account-1");
    release({ data: { data: { token: "shared-session", expires_in: 900 } } });
    expect(await first).toBe("shared-session");
    expect(await second).toBe("shared-session");
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("fails closed without a coordination backend or when login fails, without leaking upstream text", async () => {
    redis.isRedisAvailable.mockReturnValue(false);
    await expect(RelayChannelProbeAccountService.getInstance().getToken("account-1")).rejects.toThrow();
    expect(login).not.toHaveBeenCalled();
    redis.isRedisAvailable.mockReturnValue(true);
    login.mockRejectedValue(new Error("secret-value sent to upstream"));
    await expect(RelayChannelProbeAccountService.getInstance().getToken("account-1")).rejects.not.toThrow(
      "secret-value",
    );
  });
  it("checks native refresh authorization before reading stored credentials", async () => {
    const denied = Object.assign(new Error("fixture denied"), { statusCode: 403 });
    const guard = { recheck: vi.fn().mockRejectedValue(denied), recordAttempt: vi.fn(), publish: vi.fn() };
    repository.find.mockClear();
    await expect(RelayChannelProbeAccountService.getInstance().getToken("account-1", guard)).rejects.toBe(denied);
    expect(repository.find).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });
  it("does not dispatch a login when a native grant is revoked after DNS validation", async () => {
    const denied = Object.assign(new Error("fixture denied"), { statusCode: 403 });
    let checks = 0;
    const guard = {
      recheck: vi.fn(async () => {
        if (++checks >= 4) throw denied;
      }),
      recordAttempt: vi.fn(),
      publish: vi.fn(),
    };
    await expect(RelayChannelProbeAccountService.getInstance().getToken("account-1", guard)).rejects.toBe(denied);
    expect(login).not.toHaveBeenCalled();
    expect(guard.publish).not.toHaveBeenCalled();
  });
  it("keeps a previously cached session when authorization is revoked during upstream login", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    await service.getToken("account-1");
    account.lastLoginAttemptAt = new Date(0);
    const previous = cache.get("relay:probe-account:v1:session:account-1");
    const denied = Object.assign(new Error("fixture revoked"), { statusCode: 403 });
    const guard = { recheck: vi.fn(), recordAttempt: vi.fn(), publish: vi.fn() };
    login.mockImplementationOnce(async () => {
      guard.recheck.mockRejectedValue(denied);
      return { data: { data: { token: "revoked-session", expires_in: 900 } } };
    });
    await expect(service.getToken("account-1", guard)).rejects.toBe(denied);
    expect(cache.get("relay:probe-account:v1:session:account-1")).toBe(previous);
    expect(guard.publish).not.toHaveBeenCalled();
  });
  it("rejects a lost login lease before publishing a native refresh", async () => {
    const guard = { recheck: vi.fn(), recordAttempt: vi.fn(), publish: vi.fn() };
    login.mockImplementationOnce(async () => {
      cache.set("relay:probe-account:v1:login:account-1", "newer-owner");
      return { data: { data: { token: "stale-session", expires_in: 900 } } };
    });
    await expect(RelayChannelProbeAccountService.getInstance().getToken("account-1", guard)).rejects.toThrow();
    expect(guard.publish).not.toHaveBeenCalled();
    expect(cache.get("relay:probe-account:v1:login:account-1")).toBe("newer-owner");
  });
  it("does not return the old cache as a successful forced refresh when another login owns the lease", async () => {
    const service = RelayChannelProbeAccountService.getInstance();
    await service.getToken("account-1");
    account.lastLoginAttemptAt = new Date(0);
    cache.set("relay:probe-account:v1:login:account-1", "another-login");
    login.mockClear();
    await expect(
      service.getToken("account-1", { recheck: vi.fn(), recordAttempt: vi.fn(), publish: vi.fn() }),
    ).rejects.toThrow();
    expect(login).not.toHaveBeenCalled();
  });
  it("worker revocation prevents even reading account credentials", async () => {
    repository.find.mockClear();
    const denied = Object.assign(new Error("worker revoked"), { statusCode: 403 });
    await expect(
      withProbeRunExecution(
        async () => {
          throw denied;
        },
        () => RelayChannelProbeAccountService.getInstance().getToken("account-1"),
      ),
    ).rejects.toBe(denied);
    expect(repository.find).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });
  it("rechecks worker authority after DNS validation and before login dispatch", async () => {
    let revoked = false;
    const validate = vi.mocked(assertSafeOutboundUrl).getMockImplementation()!;
    vi.mocked(assertSafeOutboundUrl).mockImplementationOnce(async (url) => {
      revoked = true;
      return validate(url);
    });
    const denied = Object.assign(new Error("worker revoked"), { statusCode: 403 });
    await expect(
      withProbeRunExecution(
        async () => {
          if (revoked) throw denied;
        },
        () => RelayChannelProbeAccountService.getInstance().getToken("account-1"),
      ),
    ).rejects.toBe(denied);
    expect(login).not.toHaveBeenCalled();
  });
  it("does not publish a worker login result after a reset or revocation", async () => {
    let revoked = false;
    login.mockImplementationOnce(async () => {
      revoked = true;
      return { data: { data: { token: "fixture-session", expires_in: 900 } } };
    });
    const denied = Object.assign(new Error("worker revoked"), { statusCode: 403 });
    await expect(
      withProbeRunExecution(
        async () => {
          if (revoked) throw denied;
        },
        () => RelayChannelProbeAccountService.getInstance().getToken("account-1"),
      ),
    ).rejects.toBe(denied);
    expect(cache.has("relay:probe-account:v1:session:account-1")).toBe(false);
  });
  it("rechecks worker authority after waiting on another login lease", async () => {
    vi.useFakeTimers();
    try {
      cache.set("relay:probe-account:v1:login:account-1", "other-worker");
      let checks = 0;
      const denied = Object.assign(new Error("worker revoked during wait"), { statusCode: 403 });
      const pending = withProbeRunExecution(
        async () => {
          if (++checks >= 2) throw denied;
        },
        () => RelayChannelProbeAccountService.getInstance().getToken("account-1"),
      );
      const rejected = expect(pending).rejects.toBe(denied);
      await vi.advanceTimersByTimeAsync(300);
      await rejected;
      expect(login).not.toHaveBeenCalled();
      expect(cache.get("relay:probe-account:v1:login:account-1")).toBe("other-worker");
    } finally {
      vi.useRealTimers();
    }
  });
});
