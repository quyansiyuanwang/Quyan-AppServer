import { describe, expect, it } from "vitest";
import {
  applicationPricingSchema,
  reviewModelPricingApplicationBodySchema,
  modelPricingApplicationQuerySchema,
} from "@/api/schema/relay/model-pricing-application.schema";
const pricing = {
  model: "Example model",
  modelId: "example/model:v1",
  pricingType: "token-based",
  inputPrice: 1.25,
  outputPrice: 2.5,
  cacheCreationMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  supportedFormats: "openai-chat-completions,openai-responses",
};
describe("model pricing applications", () => {
  it("accepts explicit supported protocols and token pricing", () => {
    expect(applicationPricingSchema.parse(pricing)).toEqual(pricing);
  });
  it.each([
    { modelId: "invalid id" },
    { modelId: "x".repeat(192) },
    { supportedFormats: "all" },
    { supportedFormats: "" },
    { inputPrice: -1 },
    { inputPrice: null },
    { outputPrice: "" },
    { inputPrice: Infinity },
    { inputPrice: 1.234 },
    { cacheReadMultiplier: 101 },
    { pricingType: "per-request" },
    { fixedPrice: 1000000 },
    { model: "" },
    { id: "untrusted-id" },
  ])("rejects unsupported or lossy input %j", (patch) => {
    expect(applicationPricingSchema.safeParse({ ...pricing, ...patch }).success).toBe(false);
  });
  it("requires rejection reasons while allowing rejection without a usable price", () => {
    expect(reviewModelPricingApplicationBodySchema.parse({ action: "reject", reason: "Not supported" })).toEqual({
      action: "reject",
      reason: "Not supported",
    });
    expect(reviewModelPricingApplicationBodySchema.safeParse({ action: "reject", reason: "  " }).success).toBe(false);
    expect(reviewModelPricingApplicationBodySchema.safeParse({ action: "approve" }).success).toBe(false);
    expect(reviewModelPricingApplicationBodySchema.safeParse({ action: "approve", pricing }).success).toBe(true);
  });
  it("limits page size at the API boundary", () => {
    expect(modelPricingApplicationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(modelPricingApplicationQuerySchema.safeParse({ pageSize: 101 }).success).toBe(false);
  });
});
