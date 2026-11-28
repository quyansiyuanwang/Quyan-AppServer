import { z } from "zod";
import { RELAY_REQUEST_FORMATS } from "@quyan/shared";
import { modelPricingItemSchema } from "./relay-config.schema";

export const applicationPricingSchema = modelPricingItemSchema
  .extend({
    model: z.string().trim().min(1).max(191),
    modelId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/),
    pricingType: z.enum(["token-based", "per-request"]),
    inputPrice: z.number().min(0),
    outputPrice: z.number().min(0),
    fixedPrice: z.number().min(0).optional(),
    cacheCreationMultiplier: z.number().min(0),
    cacheReadMultiplier: z.number().min(0),
    supportedFormats: z
      .string()
      .min(1)
      .max(100)
      .refine(
        (value) =>
          value.split(",").every((format) => (RELAY_REQUEST_FORMATS as readonly string[]).includes(format.trim())),
        { params: { messageKey: "validation.fieldInvalidValue", messageParams: { field: "supportedFormats" } } },
      ),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.modelId?.length ?? 0) > 191)
      context.addIssue({
        code: "custom",
        path: ["modelId"],
        message: "Model ID is too long",
        params: { messageKey: "validation.fieldTooLong", messageParams: { field: "modelId", max: 191 } },
      });
    for (const [field, maximum, scale] of [
      ["inputPrice", 99999999.99, 2],
      ["outputPrice", 99999999.99, 2],
      ["fixedPrice", 999999.9999, 4],
      ["cacheCreationMultiplier", 100, 2],
      ["cacheReadMultiplier", 100, 2],
    ] as const) {
      const price = value[field];
      if (
        price !== undefined &&
        (!Number.isFinite(price) ||
          price > maximum ||
          Math.abs(Math.round(price * 10 ** scale) - price * 10 ** scale) >= 1e-6)
      )
        context.addIssue({
          code: "custom",
          path: [field],
          message: "Price exceeds storage precision or range",
          params: { messageKey: "relay.pricingApplicationPriceInvalid", messageParams: { max: maximum, scale } },
        });
    }
    if (value.pricingType === "per-request" && value.fixedPrice === undefined)
      context.addIssue({
        code: "custom",
        path: ["fixedPrice"],
        message: "Fixed price is required",
        params: { messageKey: "validation.fieldRequired", messageParams: { field: "fixedPrice" } },
      });
  });

export const createModelPricingApplicationBodySchema = z
  .object({
    pricing: applicationPricingSchema,
    description: z.string().trim().max(1000).optional(),
  })
  .strict();

export const reviewModelPricingApplicationBodySchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("approve"),
      pricing: applicationPricingSchema,
      reason: z.string().trim().max(1000).optional(),
    })
    .strict(),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(1).max(1000) }).strict(),
]);

export const modelPricingApplicationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  reviewStatus: z.enum(["pending", "approved", "rejected"]).optional(),
});

export const modelPricingApplicationIdSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
