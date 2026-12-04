import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const port = 10001;
const originalSend = process.send;
const originalExitCode = process.exitCode;

function mockRuntime({ role = "primary", isDevelopment = false, stallOnClose = false } = {}) {
  const serverEvents = new EventEmitter();
  const listen = vi.fn();
  const close = vi.fn((callback: () => void) => {
    if (!stallOnClose) callback();
  });
  const server = Object.assign(serverEvents, {
    listen,
    close,
    keepAliveTimeout: 0,
    headersTimeout: 0,
    requestTimeout: 0,
  });
  const createApp = vi.fn(() => ({}));
  const stopServices = vi.fn().mockResolvedValue(undefined);
  const setupService = vi.fn(() => stopServices);
  const startResourceConfig = vi.fn().mockResolvedValue(undefined);
  const stopResourceConfig = vi.fn();
  const stopResources = vi.fn();
  const checkDatabaseConnection = vi.fn();
  const checkRelayNodeReadiness = vi.fn().mockResolvedValue(undefined);
  const getRemoteTerminalGateway = vi.fn();
  const getAgentGateway = vi.fn(() => ({ handleUpgrade: vi.fn(), close: vi.fn() }));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const env = {
    runtime: { nodeRole: role, port, isDevelopment },
    database: { hiddenUrl: "mysql://root:****@localhost:3306/app_test" },
  };

  const handlers = new Map<string, () => void>();
  vi.spyOn(process, "once").mockImplementation(((event: string, handler: () => void) => {
    handlers.set(event, handler);
    return process;
  }) as typeof process.once);
  const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const send = vi.fn();
  process.send = send;

  vi.doMock("node:http", () => ({ createServer: vi.fn(() => server) }));
  vi.doMock("../../src/app", () => ({ createApp, setupService }));
  vi.doMock("../../src/config/env", () => ({ env }));
  vi.doMock("../../src/config/database", () => ({ checkDatabaseConnection, disconnectDatabase: vi.fn() }));
  vi.doMock("../../src/config/relay-node-readiness", () => ({ checkRelayNodeReadiness }));
  vi.doMock("../../src/services/infrastructure/ai-resource-config.service", () => ({
    AIResourceConfigService: { getInstance: () => ({ start: startResourceConfig, stop: stopResourceConfig }) },
  }));
  vi.doMock("../../src/services/infrastructure/ai-resource.service", () => ({
    AIResourceService: { getInstance: () => ({ stop: stopResources }) },
  }));
  vi.doMock("../../src/services/infrastructure/relay-payload.service", () => ({
    relayPayloadStorageEnabled: () => false,
    closeRelayPayloadStore: vi.fn(),
  }));
  vi.doMock("../../src/middleware/logging", () => ({ disposeRequestLogService: vi.fn() }));
  vi.doMock("../../src/services/infrastructure/redis.service", () => ({
    RedisService: { getInstance: () => ({ close: vi.fn() }) },
  }));
  vi.doMock("../../src/util/logger", () => ({ LogCategory: { UTIL: "UTIL" }, getLogger: () => logger }));
  vi.doMock("../../src/modules/remote-terminal/gateway/gateway.service", () => ({
    RemoteTerminalGatewayService: { getInstance: getRemoteTerminalGateway },
  }));
  vi.doMock("../../src/modules/remote-terminal/gateway/bootstrap", () => ({
    RemoteTerminalGatewayBootstrap: class {
      handleUpgrade = vi.fn(() => true);
      close = vi.fn();
    },
  }));
  vi.doMock("../../src/services/agent/agent-runtime.gateway", () => ({
    AgentRuntimeGateway: { getInstance: getAgentGateway },
  }));

  return {
    server,
    listen,
    close,
    createApp,
    setupService,
    stopServices,
    startResourceConfig,
    stopResourceConfig,
    stopResources,
    checkDatabaseConnection,
    checkRelayNodeReadiness,
    getRemoteTerminalGateway,
    getAgentGateway,
    logger,
    env,
    handlers,
    exit,
    send,
  };
}

describe("main runtime bootstrap", () => {
  beforeEach(() => vi.resetModules());

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    process.send = originalSend;
    process.exitCode = originalExitCode;
  });

  it("boots the primary server, configures timeouts and only signals PM2 when listening", async () => {
    const m = mockRuntime({ isDevelopment: true });
    await import("../../src/main");
    await vi.waitFor(() => expect(m.listen).toHaveBeenCalledWith(port));

    expect(m.createApp).toHaveBeenCalledOnce();
    expect(m.setupService).toHaveBeenCalledOnce();
    expect(m.checkRelayNodeReadiness).not.toHaveBeenCalled();
    expect(m.startResourceConfig).toHaveBeenCalledWith({ requireSharedRead: false });
    expect(m.getRemoteTerminalGateway).toHaveBeenCalledOnce();
    expect(m.getAgentGateway).toHaveBeenCalledOnce();
    expect(m.server.listenerCount("upgrade")).toBe(1);
    expect(m.server.keepAliveTimeout).toBe(65_000);
    expect(m.server.headersTimeout).toBe(66_000);
    expect(m.server.requestTimeout).toBe(600_000);
    expect(m.logger.warn).toHaveBeenCalledWith("Running in development mode");
    expect(m.send).not.toHaveBeenCalled();
    m.server.emit("listening");
    expect(m.send).toHaveBeenCalledExactlyOnceWith("ready");
    expect(m.handlers.get("SIGINT")).toEqual(expect.any(Function));

    m.handlers.get("SIGTERM")?.();
    await vi.waitFor(() => expect(m.logger.info).toHaveBeenCalledWith("Graceful shutdown completed"));
    expect(m.stopServices).toHaveBeenCalledOnce();
    expect(m.close).toHaveBeenCalledOnce();
    expect(m.stopResources).toHaveBeenCalledOnce();
    expect(m.stopResourceConfig).toHaveBeenCalledOnce();
    expect(m.exit).not.toHaveBeenCalled();
  });

  it("forces process exit with code 1 when graceful shutdown times out", async () => {
    const m = mockRuntime({ stallOnClose: true });
    await import("../../src/main");
    await vi.waitFor(() => expect(m.listen).toHaveBeenCalledWith(port));
    vi.useFakeTimers();

    m.handlers.get("SIGINT")?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.stopServices).toHaveBeenCalledOnce();
    expect(m.close).toHaveBeenCalledOnce();
    expect(m.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(12 * 60 * 1000);
    expect(m.logger.error).toHaveBeenCalledWith("Forced shutdown after timeout");
    expect(m.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("listens only on loopback and rejects WebSocket upgrades on the relay node", async () => {
    const m = mockRuntime({ role: "relay" });
    await import("../../src/main");
    await vi.waitFor(() => expect(m.listen).toHaveBeenCalledExactlyOnceWith(port, "127.0.0.1"));

    expect(m.checkRelayNodeReadiness).toHaveBeenCalledExactlyOnceWith(m.env, m.checkDatabaseConnection);
    expect(m.startResourceConfig).toHaveBeenCalledExactlyOnceWith({ requireSharedRead: true });
    expect(m.getRemoteTerminalGateway).not.toHaveBeenCalled();
    expect(m.getAgentGateway).not.toHaveBeenCalled();
    const socket = { destroy: vi.fn() };
    m.server.emit("upgrade", {}, socket, Buffer.alloc(0));
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it("does not open a listener or signal ready when relay dependencies fail", async () => {
    const m = mockRuntime({ role: "relay" });
    m.checkRelayNodeReadiness.mockRejectedValueOnce(new Error("Relay node Redis check failed"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await import("../../src/main");
    await vi.waitFor(() => expect(m.exit).toHaveBeenCalledExactlyOnceWith(1));
    expect(error).toHaveBeenCalledExactlyOnceWith("Relay node Redis check failed");
    expect(m.createApp).not.toHaveBeenCalled();
    expect(m.setupService).not.toHaveBeenCalled();
    expect(m.listen).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });
});
