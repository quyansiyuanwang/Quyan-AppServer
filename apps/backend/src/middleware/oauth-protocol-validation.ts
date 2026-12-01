import type { RequestHandler } from "express";
import type { ZodType } from "zod";
import type { TypedRequest } from "@/types/express";
import { skipResponseWrapper } from "@/util/response-wrapper";

/** Protocol validation must run before TSOA's business-response validation. */
export function oauthProtocolValidation(schema: ZodType): RequestHandler {
  return (request, response, next) => {
    skipResponseWrapper(request as TypedRequest);
    response.set("Cache-Control", "no-store");
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_request", error_description: "Invalid OAuth request" });
      return;
    }
    request.body = parsed.data;
    next();
  };
}
