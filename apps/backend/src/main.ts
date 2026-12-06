import { AIResourceConfigService } from "./services/infrastructure/ai-resource-config.service";
import { AIResourceService } from "./services/infrastructure/ai-resource.service";
import {
  relayPayloadStorageEnabled,
  getRelayPayloadStore,
  closeRelayPayloadStore,
} from "./services/infrastructure/relay-payload.service";
import { createApp, setupService } from "./app";
import { createServer } from "node:http";
import { checkDatabaseConnection, disconnectDatabase } from "./config/database";
import { checkRelayNodeReadiness } from "./config/relay-node-readiness";
import { assertPrimaryReleaseMatches, createPrimaryReleaseHeartbeat } from "./config/relay-node-release";
import { BUILD_INFO } from "./generated/buildInfo";
import { env } from "./config/env";
import { disposeRequestLogService } from "./middleware/logging";
import { RemoteTerminalGatewayBootstrap } from "./modules/remote-terminal/gateway/bootstrap";
import { RemoteTerminalGatewayService } from "./modules/remote-terminal/gateway/gateway.service";
import { RedisService } from "./services/infrastructure/redis.service";
import { getLogger, LogCategory } from "./util/logger";
import { AgentRuntimeGateway } from "./services/agent/agent-runtime.gateway";

async function startBackend() {
  const relayNode = env.runtime.nodeRole === "relay";
  if (relayNode) {
    await checkRelayNodeReadiness(env, checkDatabaseConnection);
    await assertPrimaryReleaseMatches(env.redis, BUILD_INFO.commitHash);
  }
  const logger = getLogger("Main", LogCategory.UTIL);
  const primaryRelease =
    !relayNode && env.runtime.isProduction && env.runtime.logging.nodeId
      ? createPrimaryReleaseHeartbeat(env.redis, BUILD_INFO.commitHash, (message) => logger.warn(message))
      : undefined;
  await primaryRelease?.start();
  await AIResourceConfigService.getInstance().start({ requireSharedRead: relayNode });
  if (relayPayloadStorageEnabled()) await getRelayPayloadStore().start();
  const app = createApp();
  const stopServices = setupService();
  const port = env.runtime.port;
  const isDev = env.runtime.isDevelopment;
  const remoteTerminalGatewayBootstrap = relayNode
    ? undefined
    : new RemoteTerminalGatewayBootstrap(RemoteTerminalGatewayService.getInstance(), app);
  const agentRuntimeGateway = relayNode ? undefined : AgentRuntimeGateway.getInstance();

  if (isDev) logger.warn("Running in development mode");

  const server = createServer(app);
  server.once("listening", () => {
    if (!relayNode) logger.info(`Database: ${env.database.hiddenUrl}`);
    logger.info(`🚀 Server is running on port ${port}`);
    if (!relayNode) {
      logger.info(`📖 API 文档: http://localhost:${port}/docs`);
      logger.info(`📄 OpenAPI JSON: http://localhost:${port}/docs/openapi.json`);
    }

    // Attempt to publish readiness before PM2 starts draining the outgoing release.
    const notifyPm2 = () => {
      if (process.send) {
        process.send("ready");
        logger.info("Sent 'ready' signal to PM2");
      }
    };
    if (primaryRelease) void primaryRelease.markReady().then(notifyPm2);
    else notifyPm2();
  });

  server.on("upgrade", (request, socket, head) => {
    if (remoteTerminalGatewayBootstrap?.handleUpgrade(request, socket, head)) return;
    if (!agentRuntimeGateway?.handleUpgrade(request, socket, head)) socket.destroy();
  });

  // Configure server-level timeouts to prevent hanging connections
  server.keepAliveTimeout = 65 * 1000; // 65 seconds (slightly higher than typical load balancer timeout)
  server.headersTimeout = 66 * 1000; // 66 seconds (must be higher than keepAliveTimeout)
  server.requestTimeout = 10 * 60 * 1000; // 10 minutes for long-running requests (streaming)

  // Graceful shutdown handler
  let shutdownStarted = false;

  const closeHttpServer = (): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error && (error as { code?: string }).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
        else resolve();
      });
    });

  const gracefulShutdown = async (signal: string) => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    logger.info(`${signal} received, starting graceful shutdown`);

    // Force shutdown after 12 minutes (10min request + 2min buffer)
    const forceShutdownTimer = setTimeout(
      () => {
        logger.error("Forced shutdown after timeout");
        process.exit(1);
      },
      12 * 60 * 1000,
    );
    forceShutdownTimer.unref?.();

    try {
      await stopServices();
      await remoteTerminalGatewayBootstrap?.close();
      agentRuntimeGateway?.close();
      await closeHttpServer();
      AIResourceService.getInstance().stop();
      AIResourceConfigService.getInstance().stop();
      await disposeRequestLogService();
      await closeRelayPayloadStore();
      await RedisService.getInstance().close();
      await disconnectDatabase();
      await primaryRelease?.stop();
      logger.info("Graceful shutdown completed");
      process.exitCode = 0;
    } catch (error) {
      logger.error("Graceful shutdown failed", { error });
      process.exitCode = 1;
    } finally {
      clearTimeout(forceShutdownTimer);
    }
  };

  process.once("SIGTERM", () => void gracefulShutdown("SIGTERM"));
  process.once("SIGINT", () => void gracefulShutdown("SIGINT"));
  if (relayNode) server.listen(port, "127.0.0.1");
  else server.listen(port);
}
void startBackend().catch((error) => {
  if (env.runtime.nodeRole === "relay") {
    // No driver error details or credential-bearing configuration in startup diagnostics.
    console.error(
      error instanceof Error && /^(?:Relay |Shared logs |MySQL must |Redis must )/.test(error.message)
        ? error.message
        : "Relay backend initialization failed",
    );
    process.exit(1);
  }
  getLogger("Main", LogCategory.UTIL).error("Backend initialization failed", { error });
  process.exitCode = 1;
});
