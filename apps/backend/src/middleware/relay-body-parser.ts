import express, { type RequestHandler } from "express";
import { AI_REQUEST_LOG_PREFIX } from "@/constant/ai-request-log";
import { getAIResourceConfig } from "@/services/infrastructure/ai-resource-config.service";
import {
  captureRelayPayload,
  relayPayloadStorageEnabled,
  relayPayloadContext,
  closeRelayPayloadScope,
} from "@/services/infrastructure/relay-payload.service";
import { setRelayStoredRequest, relayStoredRequest, materializeRelayRequest } from "@/util/relay/relay-request-payload";
import { projectRelayJson, readRelayJson } from "@/util/relay/relay-payload-json";
import { scanRelayMultipart } from "@/util/relay/relay-payload-patches";
import { aiResourceContext } from "@/services/infrastructure/ai-resource.service";
import { BadRequestError } from "@/util/errors";
import { createGunzip, createInflate, createBrotliDecompress } from "node:zlib";
import { PassThrough } from "node:stream";

/** The AI guard has already admitted the request; neither parser nor disk reader runs while queued. */
export const relayPayloadBodyParser: RequestHandler = (req, res, next) => {
  const type = String(req.headers["content-type"] ?? "");
  if (
    !relayPayloadStorageEnabled() ||
    req.method !== "POST" ||
    !isRelayProxyPath(req.path) ||
    !/(?:application\/(?:[^;]+\+)?json|multipart\/form-data)/i.test(type)
  )
    return next();
  const scope = new Set<import("@/services/infrastructure/relay-payload-store").RelayPayload>();
  const controller = new AbortController();
  const signal = aiResourceContext.getStore()?.signal;
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const finish = () => {
    void closeRelayPayloadScope(scope);
  };
  const close = () => {
    if (!res.writableEnded) controller.abort();
    finish();
  };
  const aborted = () => controller.abort();
  req.once("aborted", aborted);
  res.once("close", () => req.off("aborted", aborted));
  res.once("finish", finish);
  res.once("close", close);
  relayPayloadContext.run(
    scope,
    () =>
      void (async () => {
        const json = !/^multipart\//i.test(type);
        const limits = getAIResourceConfig().relay.resourceGuard;
        const limit = (json ? limits.jsonBodyLimitMb : limits.multipartBodyLimitMb) * 1024 * 1024;
        const encoding = String(req.headers["content-encoding"] ?? "identity").toLowerCase();
        const decoder =
          encoding === "gzip"
            ? createGunzip()
            : encoding === "deflate"
              ? createInflate()
              : encoding === "br"
                ? createBrotliDecompress()
                : undefined;
        if (!decoder && encoding !== "identity")
          throw new BadRequestError("Unsupported content encoding", undefined, { messageKey: "errors.badRequest" });
        if (decoder) delete req.headers["content-encoding"];
        const input = decoder ?? new PassThrough();
        const inputError = (error: Error) => input.destroy(error);
        req.once("error", inputError);
        req.pipe(input);
        let payload;
        try {
          payload = await captureRelayPayload(input, limit, combined);
        } catch (error) {
          if (["Z_DATA_ERROR", "Z_BUF_ERROR"].includes(error?.code))
            throw new BadRequestError("Invalid compressed request body", undefined, {
              messageKey: "relayProxy.invalidJsonBody",
            });
          throw error;
        } finally {
          req.unpipe(input);
          req.off("error", inputError);
          input.destroy();
          if (!req.complete) req.resume();
        }
        const projection = json
          ? await projectRelayJson(payload, ["model", "stream", "stream_options"], combined)
          : undefined;
        setRelayStoredRequest(req, payload, projection);
        const stored = relayStoredRequest(req)!;
        stored.signal = combined;
        if (!json) {
          try {
            stored.multipart = await scanRelayMultipart(payload, type, combined);
          } catch (error) {
            await stored.payload.release();
            throw error;
          }
        }
        req.body = projection?.fields ?? { model: stored.multipart?.find((part) => part.name === "model")?.text };
        if (projection && !projection.complete) await materializeRelayRequest(req);
        stored.auditBody = json
          ? payload.size <= getAIResourceConfig().aiRequestLog.requestBodyBytes
            ? await readRelayJson(payload, combined)
            : { _truncated: true, _size: payload.size }
          : { _binary: true, _size: payload.size, _contentType: type };
        // Upstream receives decoded bytes and computes the final Content-Length from the payload.
        if (decoder) delete req.headers["content-encoding"];
        next();
      })().catch((error) => {
        if (!res.destroyed)
          next(
            error instanceof SyntaxError || /Parser cannot parse|Parser has expected/.test(String(error?.message))
              ? new BadRequestError("Invalid JSON request body", undefined, {
                  messageKey: "relayProxy.invalidJsonBody",
                })
              : error,
          );
      }),
  );
};

export const isRelayProxyPath = (path: string): boolean =>
  path === AI_REQUEST_LOG_PREFIX || path.startsWith(AI_REQUEST_LOG_PREFIX + "/");

/** Read the admitted request's snapshot; raising the limit must also reach the raw parser. */
export const relayJsonBodyParser: RequestHandler = (req, res, next) => {
  if (relayPayloadStorageEnabled()) return next();
  if (!isRelayProxyPath(req.path)) return next();
  express.raw({
    type: ["application/json", "application/*+json"],
    limit: getAIResourceConfig().relay.resourceGuard.jsonBodyLimitMb * 1024 * 1024,
  })(req, res, next);
};
