import { Prisma } from "@prisma/client";
import type { ModelPricingApplication } from "@prisma/client";
import { prisma } from "@/config/database";
import { Permission } from "@quyan/shared";
import { ConflictError } from "@/util/errors";
import { assertIamAccountUserMutation } from "../users/iam-account-user-mutation";
import type { IamAccountUserMutationGuard } from "../users/iam-account-user-mutation";
import { platformManagementGroupSnapshot } from "../users/platform-management-principal";
import { iamAccountDenied } from "../users/iam-account-principal";
import { normalizeModelPricingCreate } from "@/util/model-pricing-input";
import { MODEL_PRICING_APPLICATION_TRANSACTION_TIMEOUT_MS } from "@/constant/pricing";
import { afterRelayCatalogWrite } from "./relay-catalog-graph-cache";
import type { ModelPricingItemDto } from "@/api/dto/relay/relay-config.dto";
import type { ModelPricingApplicationStatus } from "@/api/dto/relay/model-pricing-application.dto";

export interface ModelPricingApplicationGuard {
  users: IamAccountUserMutationGuard;
  group?: { id: string; updateTime: Date };
  authorizePrice?: (id?: string) => Promise<void>;
}

const conflict = () =>
  new ConflictError("Model pricing application changed or model already exists", undefined, {
    messageKey: "relay.pricingApplicationConflict",
  });
const json = (value: ModelPricingItemDto): Prisma.InputJsonValue => ({ ...value });

export class ModelPricingApplicationRepository {
  private static instance: ModelPricingApplicationRepository;
  static getInstance() {
    return (this.instance ??= new ModelPricingApplicationRepository());
  }

  private async identity(tx: Prisma.TransactionClient, guard: ModelPricingApplicationGuard) {
    await assertIamAccountUserMutation(tx, guard.users, guard.users.targetUserId);
    if (guard.group) {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM \`groups\` WHERE id = ${guard.group.id} FOR UPDATE`);
      const current = await platformManagementGroupSnapshot(guard.users.principal, Permission.MODEL_PRICING_UPDATE, tx);
      if (current.id !== guard.group.id || current.updateTime.getTime() !== guard.group.updateTime.getTime())
        throw iamAccountDenied();
    }
  }

  private async transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await prisma.$transaction(run, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: MODEL_PRICING_APPLICATION_TRANSACTION_TIMEOUT_MS,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code))
        throw conflict();
      throw error;
    }
  }

  async list(userId: string | undefined, page: number, pageSize: number, reviewStatus?: ModelPricingApplicationStatus) {
    const where = {
      status: 1,
      ...(userId ? { submittedByUserId: userId } : {}),
      ...(reviewStatus ? { reviewStatus } : {}),
    };
    return prisma.$transaction(async (tx) => {
      const total = await tx.modelPricingApplication.count({ where });
      const items = await tx.modelPricingApplication.findMany({
        where,
        orderBy: [{ createTime: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      return { items, total, page, pageSize };
    });
  }

  async create(
    id: string,
    pricing: ModelPricingItemDto,
    description: string | undefined,
    guard: ModelPricingApplicationGuard,
  ) {
    return this.transaction(async (tx) => {
      await this.identity(tx, guard);
      const existing = await tx.modelPricing.findUnique({ where: { model: pricing.model }, select: { status: true } });
      if (existing?.status === 1) throw conflict();
      const userId = guard.users.targetUserId;
      const row = await tx.modelPricingApplication.create({
        data: {
          id,
          submittedByUserId: userId,
          model: pricing.model,
          pendingKey: `${userId}:${pricing.model}`,
          proposedPricing: json(pricing),
          description,
        },
      });
      await this.identity(tx, guard);
      return row;
    });
  }

  async review(
    id: string,
    action: "approve" | "reject",
    pricing: ModelPricingItemDto | undefined,
    reason: string | undefined,
    guard: ModelPricingApplicationGuard,
  ) {
    const row = await this.transaction(async (tx) => {
      await this.identity(tx, guard);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM model_pricing_applications WHERE id = ${id} FOR UPDATE`);
      const application = await tx.modelPricingApplication.findFirst({ where: { id, status: 1 } });
      if (!application || application.reviewStatus !== "pending") throw conflict();
      let modelPricingId: string | undefined;
      if (action === "approve") {
        if (!pricing || !guard.authorizePrice) throw iamAccountDenied();
        const { modelId, ...input } = pricing;
        const data = normalizeModelPricingCreate({ ...input, provider: modelId || pricing.model });
        await guard.authorizePrice();
        await tx.$queryRaw(Prisma.sql`SELECT id FROM model_pricing WHERE model = ${data.model} FOR UPDATE`);
        const existing = await tx.modelPricing.findUnique({ where: { model: data.model } });
        if (existing?.status === 1) throw conflict();
        if (existing) await guard.authorizePrice(existing.id);
        const model = existing
          ? await tx.modelPricing.update({ where: { id: existing.id }, data: { ...data, status: 1 } })
          : await tx.modelPricing.create({ data });
        modelPricingId = model.id;
        await guard.authorizePrice(model.id);
      }
      const updated = await tx.modelPricingApplication.update({
        where: { id },
        data: {
          reviewStatus: action === "approve" ? "approved" : "rejected",
          pendingKey: null,
          finalPricing: pricing ? json(pricing) : Prisma.DbNull,
          reviewedByUserId: guard.users.targetUserId,
          reviewedAt: new Date(),
          reviewReason: reason,
          modelPricingId,
        },
      });
      await this.identity(tx, guard);
      if (modelPricingId) await guard.authorizePrice!(modelPricingId);
      return updated;
    });
    if (action === "approve") await afterRelayCatalogWrite(Promise.resolve(row));
    return row;
  }
}

export type ModelPricingApplicationRecord = ModelPricingApplication;
