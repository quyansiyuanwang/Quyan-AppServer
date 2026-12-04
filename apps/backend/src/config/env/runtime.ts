import path from "node:path";
import { buildRequestSizeLimitsConfig } from "./request-size";
import { buildFirstPartyOrigins, resolveRootDomain, resolveTrustedRootDomains } from "./domain";
import type { EnvSnapshot } from "./source";

export function buildRuntimeConfig(source: EnvSnapshot) {
  const nodeEnv = String(source.NODE_ENV || "unknown");
  const port = source.PORT;
  if (!port) throw new Error("PORT is not defined in environment variables");

  const trustProxyRaw = String(source.TRUST_PROXY_HOPS || "1").trim();
  if (!/^\d+$/.test(trustProxyRaw)) throw new Error("TRUST_PROXY_HOPS must be an integer between 0 and 10");
  const trustProxyHops = Number(trustProxyRaw);
  if (trustProxyHops < 0 || trustProxyHops > 10)
    throw new Error("TRUST_PROXY_HOPS must be an integer between 0 and 10");

  const isProduction = nodeEnv === "production";
  const nodeRole = source.APPSERVER_NODE_ROLE ?? "primary";
  if (nodeRole !== "primary" && nodeRole !== "relay") throw new Error("APPSERVER_NODE_ROLE must be primary or relay");
  const cwd = process.cwd();
  const rawLogDirectory = source.SERVER_LOG_DIR?.trim();
  const logDirectory = rawLogDirectory ? path.resolve(cwd, rawLogDirectory) : undefined;
  const logNodeId = source.SERVER_LOG_NODE_ID?.trim();
  if (Boolean(logDirectory) !== Boolean(logNodeId))
    throw new Error("SERVER_LOG_DIR and SERVER_LOG_NODE_ID must be configured together");
  if (logNodeId && !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(logNodeId))
    throw new Error("SERVER_LOG_NODE_ID must be a lowercase hostname label of up to 32 characters");
  if (rawLogDirectory && !path.isAbsolute(rawLogDirectory)) throw new Error("SERVER_LOG_DIR must be an absolute path");
  if (logDirectory) {
    const outside = (relative: string) =>
      relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    if (!outside(path.relative(cwd, logDirectory)) || !outside(path.relative(logDirectory, cwd)))
      throw new Error("SERVER_LOG_DIR must be absolute and outside the backend deployment directory");
  }
  if (nodeRole === "relay") {
    if (!isProduction || !logDirectory || !source.REDIS_HOST?.trim() || !/^\d+$/.test(source.REDIS_DB?.trim() ?? ""))
      throw new Error("Relay nodes require production mode, shared logging, and explicit REDIS_HOST and REDIS_DB");
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
      throw new Error("Relay node PORT must be an integer between 1 and 65535");
    if (trustProxyHops !== 1) throw new Error("Relay nodes require exactly one trusted local reverse proxy");
  }
  const rootDomain = resolveRootDomain(source, isProduction);
  const trustedRootDomains = resolveTrustedRootDomains(source, isProduction);
  const configuredCorsAllowedOrigins = String(source.CORS_ALLOWED_ORIGINS || "").trim();
  const corsAllowedOrigins =
    configuredCorsAllowedOrigins ||
    trustedRootDomains
      .flatMap((domain) => buildFirstPartyOrigins(domain, isProduction ? undefined : ":5173"))
      .join(",");
  if (
    corsAllowedOrigins
      .split(",")
      .map((origin) => origin.trim())
      .some((origin) => origin.includes("*") || origin.startsWith("regex:"))
  )
    throw new Error("CORS_ALLOWED_ORIGINS only supports exact origins");

  return {
    isProduction,
    isDevelopment: nodeEnv === "development",
    isTest: nodeEnv === "test",
    nodeEnv,
    agentRuntimeLocal: source.AGENT_RUNTIME_LOCAL === "true",
    rootDomain,
    trustedRootDomains,
    port: Number.parseInt(port, 10),
    trustProxyHops,
    corsAllowedOrigins,
    cwd,
    nodeRole,
    logging: {
      directory: logDirectory ?? path.join(cwd, "logs"),
      nodeId: logNodeId,
      disableConsoleLog: source.DISABLE_CONSOLE_LOG === "true",
      enableFileLogging: source.ENABLE_FILE_LOGGING === "true",
    },
    requestSizeLimits: buildRequestSizeLimitsConfig(source),
  };
}
