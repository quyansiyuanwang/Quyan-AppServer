import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/config/database";
import { env } from "@/config/env";
import { Permission } from "@quyan/shared";
import { IamAuthorizationService } from "@/iam/iam-authorization.service";
import { ModelPricingApplicationService } from "@/services/relay/model-pricing-application.service";
import { platformModelPricingArn } from "@/iam/resources/platform-model-pricing-resources";
import type { TypedRequest } from "@/types/express";
const service = ModelPricingApplicationService.getInstance(),
  originalMode = env.security.iamAuthorizationMode;
let submitter: string, admin: string, other: string;
const user = async (permissions: Permission[]) => {
  const group = await prisma.group.create({
    data: { username: `pricing-group-${randomUUID()}`, name: "Pricing fixture", level: 0, permissions },
  });
  return (
    await prisma.user.create({
      data: {
        username: `pricing-user-${randomUUID()}`,
        password: "fixture-only",
        groupId: group.id,
        permissionAdds: [],
        permissionRemoves: [],
      },
    })
  ).id;
};
const request = (id: string) =>
  ({
    user: { userId: id },
    authContext: { principalUserId: id, accountOwnerId: id },
    headers: {},
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
  }) as unknown as TypedRequest;
const pricing = (model = `fixture-${randomUUID()}`) => ({
  model,
  modelId: "upstream/model",
  pricingType: "token-based" as const,
  inputPrice: 1,
  outputPrice: 2,
  cacheCreationMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  supportedFormats: "openai-chat-completions",
});
beforeEach(async () => {
  vi.restoreAllMocks();
  env.security.iamAuthorizationMode = "enforce";
  submitter = await user([Permission.RELAY_CHANNEL_SUBMIT]);
  other = await user([Permission.RELAY_CHANNEL_SUBMIT]);
  admin = await user([Permission.MODEL_PRICING_READ, Permission.MODEL_PRICING_UPDATE]);
});
afterEach(() => {
  vi.restoreAllMocks();
  env.security.iamAuthorizationMode = originalMode;
});

describe("model pricing application persistence and authorization", () => {
  it("isolates the submitter's records and paginates management results", async () => {
    const row = await service.create({ pricing: pricing() }, request(submitter));
    await service.create({ pricing: pricing() }, request(other));
    const own = await service.list(true, {}, request(submitter));
    expect(own.items.map((item) => item.id)).toEqual([row.id]);
    expect((await service.list(true, {}, request(other))).items.some((item) => item.id === row.id)).toBe(false);
    const managed = await service.list(false, { page: 1, pageSize: 1 }, request(admin));
    expect(managed.items).toHaveLength(1);
    expect(managed.total).toBeGreaterThanOrEqual(2);
    await expect(service.list(false, {}, request(submitter))).rejects.toMatchObject({ statusCode: 403 });
  });
  it.each(["legacy", "shadow", "enforce"] as const)(
    "uses separate submit and review capabilities in %s mode",
    async (mode) => {
      env.security.iamAuthorizationMode = mode;
      const row = await service.create({ pricing: pricing() }, request(submitter));
      await expect(
        service.review(row.id, { action: "reject", reason: "Not accepted" }, request(submitter)),
      ).rejects.toMatchObject({ statusCode: 403 });
      const result = await service.review(row.id, { action: "reject", reason: "Not accepted" }, request(admin));
      expect(result.reviewStatus).toBe("rejected");
    },
  );
  it("rejects duplicate pending requests and existing active models", async () => {
    const input = pricing();
    await service.create({ pricing: input }, request(submitter));
    await expect(service.create({ pricing: input }, request(submitter))).rejects.toMatchObject({ statusCode: 409 });
    const existing = pricing();
    await prisma.modelPricing.create({
      data: { model: existing.model, pricingType: "token-based", inputPrice: 1, outputPrice: 2 },
    });
    await expect(service.create({ pricing: existing }, request(submitter))).rejects.toMatchObject({ statusCode: 409 });
  });
  it("atomically approves adjusted pricing without changing the original proposal", async () => {
    const proposal = pricing();
    const row = await service.create({ pricing: proposal }, request(submitter));
    const final = { ...proposal, inputPrice: 3, outputPrice: 6, modelId: "upstream/reviewed" };
    const result = await service.review(row.id, { action: "approve", pricing: final }, request(admin));
    expect(result).toMatchObject({
      reviewStatus: "approved",
      proposedPricing: proposal,
      finalPricing: final,
      reviewedByUserId: admin,
    });
    const model = await prisma.modelPricing.findUniqueOrThrow({ where: { model: proposal.model } });
    expect(Number(model.inputPrice)).toBe(3);
    expect(model.provider).toBe("upstream/reviewed");
    await expect(service.review(row.id, { action: "approve", pricing: final }, request(admin))).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(await prisma.modelPricing.count({ where: { model: proposal.model } })).toBe(1);
  });
  it("commits only one result when two administrators approve concurrently", async () => {
    const input = pricing(),
      row = await service.create({ pricing: input }, request(submitter));
    const secondAdmin = await user([Permission.MODEL_PRICING_READ, Permission.MODEL_PRICING_UPDATE]);
    const results = await Promise.allSettled(
      [admin, secondAdmin].map((actor) =>
        service.review(row.id, { action: "approve", pricing: input }, request(actor)),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { statusCode: 409 } });
    expect(await prisma.modelPricing.count({ where: { model: input.model } })).toBe(1);
    expect((await prisma.modelPricingApplication.findUniqueOrThrow({ where: { id: row.id } })).reviewStatus).toBe(
      "approved",
    );
  });
  it("rejects without validating obsolete prices and permits a new application", async () => {
    const input = pricing(),
      row = await service.create({ pricing: input }, request(submitter));
    await service.review(row.id, { action: "reject", reason: "Provide a supported protocol" }, request(admin));
    expect(await prisma.modelPricing.count({ where: { model: input.model } })).toBe(0);
    const replacement = await service.create({ pricing: input }, request(submitter));
    expect(replacement.id).not.toBe(row.id);
  });
  it("leaves an application pending when another writer adds that model first", async () => {
    const input = pricing(),
      row = await service.create({ pricing: input }, request(submitter));
    await prisma.modelPricing.create({ data: { model: input.model, inputPrice: 9, outputPrice: 9 } });
    await expect(service.review(row.id, { action: "approve", pricing: input }, request(admin))).rejects.toMatchObject({
      statusCode: 409,
    });
    expect((await prisma.modelPricingApplication.findUniqueOrThrow({ where: { id: row.id } })).reviewStatus).toBe(
      "pending",
    );
  });
  it("rolls back pricing and review status if the created model resource is denied", async () => {
    const input = pricing(),
      row = await service.create({ pricing: input }, request(submitter));
    const iam = IamAuthorizationService.getInstance(),
      original = iam.authorize.bind(iam);
    vi.spyOn(iam, "authorize").mockImplementation(async (args) =>
      args.action === "quyan:model_pricing:CreatePricing" &&
      args.resource.startsWith(platformModelPricingArn("fixture").replace("fixture", ""))
        ? { decision: "ExplicitDeny", reason: "explicit-deny", matchedStatements: [] }
        : original(args),
    );
    await expect(service.review(row.id, { action: "approve", pricing: input }, request(admin))).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(await prisma.modelPricing.count({ where: { model: input.model } })).toBe(0);
    expect((await prisma.modelPricingApplication.findUniqueOrThrow({ where: { id: row.id } })).reviewStatus).toBe(
      "pending",
    );
  });
  it("rejects missing identity and OAuth callers", async () => {
    await expect(
      service.create({ pricing: pricing() }, { user: { userId: submitter } } as TypedRequest),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      service.create({ pricing: pricing() }, { ...request(submitter), oauthAccessToken: {} } as TypedRequest),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
