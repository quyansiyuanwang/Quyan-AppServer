import { getAIResourceConfig } from "@/services/infrastructure/ai-resource-config.service";
import { aiResourceGuard } from "./middleware/ai-resource-guard";
import { isRelayProxyPath, relayJsonBodyParser, relayPayloadBodyParser } from "./middleware/relay-body-parser";
import { relayStoredRequest } from "./util/relay/relay-request-payload";
import { ChinaHolidayCalendarService } from "./services/relay/china-holiday-calendar.service";
import express from "express";
import type { TypedRequest } from "@/types/express";
import { runWithRequestContext } from "./util/request-context";
import cors from "cors";
import helmet from "helmet";
import { loggingMiddleware } from "./middleware/logging";
import { earlyAIRequestAuditMiddleware } from "./middleware/ai-request-audit";
import { exceptionMiddleware } from "./middleware/exception";
import { requestIdMiddleware } from "./middleware/request_id";
import { urlTokenExtractor } from "./middleware/auth/url_token_extractor";
import { responseWrapperMiddleware } from "./middleware/response-wrapper";
import { ipBlacklistCheckMiddleware } from "./middleware/ip-blacklist-check";
import { errorTrackerMiddleware } from "./middleware/error-tracker";
import { streamingMiddleware } from "./middleware/streaming.middleware";
import { localeMiddleware } from "./middleware/locale";
import { createRequestSizeGuard } from "./middleware/request-size-guard";
import { startMemoryMonitor } from "./middleware/memory-monitor";
import { DeveloperMonitorSchedulerService } from "./services/developer/developer-monitor-scheduler.service";
import { RelayChannelProbeService } from "./services/relay/relay-channel-probe.service";
import { RelayProbeRoundSchedulerService } from "./services/relay/relay-probe-round-scheduler.service";
import { RelayChannelProviderSettlementSchedulerService } from "./services/relay/relay-channel-provider-settlement-scheduler.service";
import { DataLifecycleSchedulerService } from "./services/system/data-lifecycle-scheduler.service";
import { CarpoolExpirationSchedulerService } from "./services/billing/carpool-expiration-scheduler.service";
import { AlipayRecoverySchedulerService } from "./services/billing/alipay-recovery-scheduler.service";
import { RegisterRoutes } from "@/build/routes";
import { HttpStatusCode } from "axios";
import { CustomCode } from "./constant/custom-code";
import { env } from "./config/env";
import { registerSwaggerUi } from "./util/swagger-ui";
import { SystemService } from "./services/system/system.service";
import { RedisService } from "./services/infrastructure/redis.service";
import { getLogger, LogCategory } from "./util/logger";
import { sendApplicationError } from "./util/response-renderer";
import { createCorsOriginAllowlist, isCorsOriginAllowed } from "./util/cors-origin-matcher";
import { ForbiddenError } from "./util/errors";

const logger = getLogger("App", LogCategory.APPLICATION);
const LARGE_REQUEST_LOG_THRESHOLD_BYTES = 1024 * 1024;

function parseContentLength(value: string | string[] | undefined): number | null {
  if (!value) return null;

  const rawValue = Array.isArray(value) ? value[0] : value;
  const contentLength = Number.parseInt(rawValue, 10);
  return Number.isFinite(contentLength) && contentLength >= 0 ? contentLength : null;
}

export function createApp() {
  const app = express();
  const requestSizeLimitConfig = env.runtime.requestSizeLimits;
  app.set("trust proxy", env.runtime.trustProxyHops);
  // Scope even unauthenticated/failed requests; authentication enriches this same request in place.
  app.use((request, _response, next) => runWithRequestContext(request as TypedRequest, next));
  app.use(requestIdMiddleware);
  if (env.runtime.nodeRole === "relay")
    app.use((req, res, next) => {
      if (isRelayProxyPath(req.path)) return next();
      sendRouteNotFound(req, res);
    });
  app.use(earlyAIRequestAuditMiddleware);

  // Keep Swagger's existing inline assets working; CSP can be introduced separately
  // after auditing the generated documentation page.
  app.use(helmet({ contentSecurityPolicy: false }));

  const corsAllowedOrigins = createCorsOriginAllowlist(env.runtime.corsAllowedOrigins);

  // 允许前端跨域访问
  app.use(
    cors({
      origin: (origin, callback) => {
        // Non-browser callers may not send Origin header.
        if (!origin) return callback(null, true);

        if (corsAllowedOrigins.length === 0) return callback(null, true);
        if (isCorsOriginAllowed(origin, corsAllowedOrigins)) return callback(null, true);

        return callback(new Error("Not allowed by CORS"));
      },
      credentials: true,
      exposedHeaders: ["x-request-id", "x-upstream-request-id"],
    }),
  );

  // Record request size before body parsers run. This makes large uploads visible even
  // if the request later times out or fails before the normal finish log is written.
  app.use((req, res, next) => {
    const contentLengthBytes = parseContentLength(req.headers["content-length"]);
    res.locals.requestSize = {
      contentLengthBytes,
      contentType: req.headers["content-type"],
      transferEncoding: req.headers["transfer-encoding"],
    };

    if (contentLengthBytes !== null && contentLengthBytes >= LARGE_REQUEST_LOG_THRESHOLD_BYTES)
      logger.info("Large request received", {
        method: req.method,
        path: isRelayProxyPath(req.path.toLowerCase()) ? req.path : req.originalUrl || req.url,
        contentLengthBytes,
        contentType: req.headers["content-type"],
        ip: req.ip || req.socket.remoteAddress,
      });

    next();
  });

  app.use(aiResourceGuard);

  // ── 实际字节计数守卫（两层防护）────────────────────────────────────────
  // 第一层：检查 Content-Length 头（快速拒绝诚实客户端的超大请求）
  // 第二层：监听 data 事件计算实际到达字节，防止伪造 Content-Length 的攻击
  // 必须在所有 body-parser 之前注册
  app.use((req, res, next) =>
    createRequestSizeGuard({
      maxJsonBytes:
        (isRelayProxyPath(req.path)
          ? getAIResourceConfig().relay.resourceGuard.jsonBodyLimitMb
          : requestSizeLimitConfig.jsonBodyLimitMb) *
        1024 *
        1024,
      maxMultipartBytes: getAIResourceConfig().relay.resourceGuard.multipartBodyLimitMb * 1024 * 1024,
      maxArchiveBytes: requestSizeLimitConfig.archiveImportBodyLimitMb * 1024 * 1024,
      maxOtherBytes: requestSizeLimitConfig.otherBodyLimitMb * 1024 * 1024,
    })(req, res, next),
  );

  // Keep multipart relay uploads bounded. Large image payloads can otherwise monopolize
  // memory and bandwidth on small instances before route-level guards run.
  app.use(relayPayloadBodyParser);
  app.use("/relay/proxy", (req, res, next) =>
    relayStoredRequest(req)
      ? next()
      : express.raw({
          type: ["multipart/form-data"],
          limit: `${getAIResourceConfig().relay.resourceGuard.multipartBodyLimitMb}mb`,
        })(req, res, next),
  );
  app.use(relayJsonBodyParser);
  app.use(
    "/v1/data-maintenance/imports",
    express.raw({
      type: ["application/gzip", "application/x-gzip", "application/octet-stream"],
      limit: `${requestSizeLimitConfig.archiveImportBodyLimitMb}mb`,
    }),
  );
  const jsonParser = express.json({ limit: `${requestSizeLimitConfig.jsonBodyLimitMb}mb` });
  const formParser = express.urlencoded({ extended: true, limit: `${requestSizeLimitConfig.urlencodedBodyLimitMb}mb` });
  app.use((req, res, next) =>
    isRelayProxyPath(req.path) && (Buffer.isBuffer(req.body) || relayStoredRequest(req))
      ? next()
      : jsonParser(req, res, next),
  );
  app.use((req, res, next) =>
    isRelayProxyPath(req.path) && (Buffer.isBuffer(req.body) || relayStoredRequest(req))
      ? next()
      : formParser(req, res, next),
  );
  // Trust only the explicitly configured number of reverse-proxy hops.
  // The default (0) prevents client-controlled forwarding headers from affecting req.ip.
  app.set("trust proxy", env.runtime.trustProxyHops);

  app.use((req, _res, next) => {
    const originalCookie = req.res?.cookie?.bind(req.res);
    const originalClearCookie = req.res?.clearCookie?.bind(req.res);

    if (req.res && originalCookie && originalClearCookie) {
      req.res.cookie = originalCookie;
      req.res.clearCookie = originalClearCookie;
    }

    next();
  });

  // 内存监控：使用独立定时器，与请求周期解耦，避免在每次请求上调用 process.memoryUsage()
  // RSS includes external buffers; use the same configurable high watermark as AI admission.
  startMemoryMonitor({
    intervalMs: 60000,
    get warningThresholdMb() {
      return getAIResourceConfig().aiResources.memory.highWatermarkBytes / 1024 / 1024;
    },
  });

  app.use(localeMiddleware);

  // Configure server timeouts to prevent hanging connections
  app.use((req, res, next) => {
    const timeout = isRelayProxyPath(req.path)
      ? getAIResourceConfig().relay.resourceGuard.downstreamIdleTimeoutMs
      : 600000;
    res.setTimeout(timeout, () => {
      logger.warn("Response timeout", { path: req.path, method: req.method });
      if (!res.headersSent)
        sendApplicationError(
          res,
          {
            statusCode: HttpStatusCode.GatewayTimeout,
            // 沿用既有字面量 504：`CustomCode` 中没有对应成员，改为其他值会改变外部契约
            code: HttpStatusCode.GatewayTimeout,
            descriptor: { key: "errors.gatewayTimeout" },
          },
          req,
        );
    });
    next();
  });

  // URL token 提取中间件 - 将 URL 参数中的 token 转换为 Authorization header
  app.use(urlTokenExtractor);

  app.use(loggingMiddleware);

  // 响应包装中间件 - 将所有成功响应包装为 {code, message, data} 格式
  // 必须在路由注册前，以便重写 res.json 方法
  app.use(responseWrapperMiddleware);

  // 错误跟踪中间件 - 跟踪 IP 错误并自动封禁
  // 必须在 IP 黑名单检查之前，以便拦截被封禁IP的403响应
  app.use(errorTrackerMiddleware);

  // IP 黑名单检查中间件 - 阻止被封禁的 IP 访问
  app.use(ipBlacklistCheckMiddleware);

  // 流式响应中间件 - 拦截并处理 stream=true 的请求
  app.use(streamingMiddleware);

  // The former DeveloperProject surface has been replaced by independently distributed products.
  app.use((req, _res, next) => {
    if (
      req.path === "/v1/kv" ||
      req.path.startsWith("/v1/kv/") ||
      req.path === "/v1/developer" ||
      req.path.startsWith("/v1/developer/")
    ) {
      next(
        new ForbiddenError(
          "旧 DeveloperProject API 已停用，请迁移至 /v1/products",
          CustomCode.DEVELOPER_PRODUCT_LEGACY_DISABLED,
          { messageKey: "auth.legacyDeveloperApiDisabled" },
        ),
      );
      return;
    }
    next();
  });

  // 注册所有 TSOA 生成的路由（包括 auth, user, docs/openapi.json 等）
  // 必须在 Swagger UI 之前注册，以便 /docs/openapi.json 能正常工作
  RegisterRoutes(app);
  if (env.runtime.nodeRole !== "relay") registerSwaggerUi(app);
  app.use(sendRouteNotFound);

  app.use(exceptionMiddleware);

  return app;
}

function sendRouteNotFound(req: express.Request, res: express.Response): void {
  sendApplicationError(
    res,
    {
      statusCode: HttpStatusCode.NotFound,
      code: CustomCode.NOT_FOUND,
      descriptor: { key: "errors.notFound" },
    },
    req,
  );
}

export function setupService(): () => Promise<void> {
  logger.info("Initializing services...");
  RedisService.getInstance();
  const calendar = ChinaHolidayCalendarService.getInstance();
  calendar.start();
  if (env.runtime.nodeRole === "relay") return () => calendar.stop();

  SystemService.getInstance(); // init for uptime

  // 验证系统 OAuth 客户端（仅验证不创建）
  import("./services/users/oauth-client-bootstrap.service")
    .then(({ OAuthClientBootstrapService }) => {
      import("./config/database").then(({ prisma }) => {
        OAuthClientBootstrapService.getInstance(prisma)
          .verifySystemClients()
          .catch((error) => logger.error("Failed to verify system OAuth clients", { error }));
      });
    })
    .catch((error) => logger.error("Failed to load OAuth client bootstrap service", { error }));

  const schedulers = [
    DeveloperMonitorSchedulerService.getInstance(),
    RelayChannelProbeService.getInstance(),
    RelayProbeRoundSchedulerService.getInstance(),
    RelayChannelProviderSettlementSchedulerService.getInstance(),
    DataLifecycleSchedulerService.getInstance(),
    CarpoolExpirationSchedulerService.getInstance(),
    AlipayRecoverySchedulerService.getInstance(),
  ];
  for (const scheduler of schedulers) scheduler.start();
  return async () => {
    for (const scheduler of schedulers) scheduler.stop();
    await calendar.stop();
  };
}
