import { isDeepStrictEqual } from "node:util";
import { createId } from "@paralleldrive/cuid2";
import { Permission } from "@quyan/shared";
import type { IamPrincipal } from "@quyan/shared";
import { env } from "@/config/env";
import { IamAuthorizationService } from "@/iam/iam-authorization.service";
import { fingerprintIamPolicies } from "@/iam/evaluator/policy-set-fingerprint";
import { getIamPrincipal } from "@/iam/request/principal-context";
import { requestConditionContext } from "@/iam/request/condition-context";
import {
  ownModelPricingApplicationArn,
  managedModelPricingApplicationArn,
} from "@/iam/resources/model-pricing-application-resources";
import {
  platformModelPricingArn,
  platformModelPricingCollectionArn,
} from "@/iam/resources/platform-model-pricing-resources";
import { ModelPricingApplicationRepository } from "@/store/relay/model-pricing-application.repository";
import type {
  ModelPricingApplicationGuard,
  ModelPricingApplicationRecord,
} from "@/store/relay/model-pricing-application.repository";
import { IamAccountUserRepository, iamAccountDenied } from "@/store/users/iam-account-principal";
import { captureIamAccessKeyRevision } from "@/store/users/iam-access-key-authority";
import { PlatformManagementReadRepository } from "@/store/system/platform-management-read.repository";
import { PermissionService } from "../users/permission.service";
import BusinessLogService from "../system/businesslog.service";
import { OperationCategory, OperationType } from "@/constant/operation-type";
import { buildBusinessLogRequestContext } from "@/util/business-log-context";
import { BadRequestError } from "@/util/errors";
import { getLogger, LogCategory } from "@/util/logger";
import {
  createModelPricingApplicationBodySchema,
  reviewModelPricingApplicationBodySchema,
  modelPricingApplicationQuerySchema,
} from "@/api/schema/relay/model-pricing-application.schema";
import type {
  ModelPricingApplicationDto,
  ModelPricingApplicationStatus,
  CreateModelPricingApplicationRequest,
  ReviewModelPricingApplicationRequest,
} from "@/api/dto/relay/model-pricing-application.dto";
import type { TypedRequest } from "@/types/express";

export class ModelPricingApplicationService {
  private static instance: ModelPricingApplicationService;
  static getInstance() {
    return (this.instance ??= new ModelPricingApplicationService());
  }
  private readonly repository = ModelPricingApplicationRepository.getInstance();

  private dto(row: ModelPricingApplicationRecord): ModelPricingApplicationDto {
    return {
      id: row.id,
      submittedByUserId: row.submittedByUserId,
      proposedPricing: createModelPricingApplicationBodySchema.shape.pricing.parse(row.proposedPricing),
      finalPricing: row.finalPricing
        ? createModelPricingApplicationBodySchema.shape.pricing.parse(row.finalPricing)
        : undefined,
      description: row.description ?? undefined,
      reviewStatus: row.reviewStatus as ModelPricingApplicationStatus,
      reviewedByUserId: row.reviewedByUserId ?? undefined,
      reviewedAt: row.reviewedAt ?? undefined,
      reviewReason: row.reviewReason ?? undefined,
      modelPricingId: row.modelPricingId ?? undefined,
      createTime: row.createTime,
      updateTime: row.updateTime,
    };
  }

  private async authorize(
    request: TypedRequest,
    permission: Permission,
    action: string,
    resource: string,
    principal: IamPrincipal,
  ) {
    if (
      !isDeepStrictEqual(getIamPrincipal(request), principal) ||
      request.oauthAccessToken ||
      request.user?.userId !== principal.subjectUserId
    )
      throw iamAccountDenied();
    const mode = env.security.iamAuthorizationMode;
    if (!["legacy", "shadow", "enforce"].includes(mode)) throw iamAccountDenied();
    if (
      mode !== "enforce" &&
      !(
        await PermissionService.getInstance().checkUserPermissions(principal.subjectUserId, [permission], {
          assumedRoleSessionId: principal.roleSessionId,
        })
      ).hasPermission
    )
      throw iamAccountDenied();
    if (mode !== "legacy") {
      try {
        const result = await IamAuthorizationService.getInstance().authorize({
          principal,
          action,
          resource,
          context: requestConditionContext(request, principal),
        });
        if (!result || result.decision !== "Allow") throw iamAccountDenied();
        (request.iamDecisions ??= []).push({ ...result, action, resource });
      } catch (error) {
        if (mode === "enforce") throw error;
        getLogger("ModelPricingApplication", LogCategory.SECURITY).warn(
          "Model pricing application shadow authorization failed",
          { action },
        );
      }
    }
  }

  private async guard(
    request: TypedRequest,
    permission: Permission,
    action: string,
    resource: (principal: IamPrincipal) => string,
    managed: boolean,
  ) {
    const identity = getIamPrincipal(request);
    if (!identity || identity.subjectUserId !== identity.principalUserId || request.oauthAccessToken)
      throw iamAccountDenied();
    const principal = { ...identity },
      mode = env.security.iamAuthorizationMode;
    const accessKeyId = request.accessKey?.id;
    const keyRevision = await captureIamAccessKeyRevision(principal, accessKeyId);
    const iam = IamAuthorizationService.getInstance();
    const fingerprint = mode !== "legacy" ? fingerprintIamPolicies(await iam.loadPolicies(principal)) : undefined;
    const snapshots = PlatformManagementReadRepository.getInstance();
    const management = managed ? await snapshots.snapshot(principal, permission) : undefined;
    const users =
      management?.users ??
      (await IamAccountUserRepository.getInstance().targets(principal, [
        ...new Set([principal.subjectUserId, principal.accountOwnerId]),
      ]));
    const recheck = async () => {
      if (
        env.security.iamAuthorizationMode !== mode ||
        request.accessKey?.id !== accessKeyId ||
        (await captureIamAccessKeyRevision(principal, accessKeyId)) !== keyRevision ||
        (fingerprint !== undefined && fingerprintIamPolicies(await iam.loadPolicies(principal)) !== fingerprint)
      )
        throw iamAccountDenied();
      await this.authorize(request, permission, action, resource(principal), principal);
      if (management) await snapshots.recheck(principal, permission, management);
      else {
        const current = await IamAccountUserRepository.getInstance().targets(principal, [
          ...new Set([principal.subjectUserId, principal.accountOwnerId]),
        ]);
        if (
          current.length !== users.length ||
          current.some(
            (row) =>
              !users.some(
                (expected) => expected.id === row.id && expected.updateTime.getTime() === row.updateTime.getTime(),
              ),
          )
        )
          throw iamAccountDenied();
      }
    };
    await recheck();
    const guard: ModelPricingApplicationGuard = {
      users: { principal, targetUserId: principal.subjectUserId, users, recheck },
      group: management?.group,
    };
    return guard;
  }

  async create(input: CreateModelPricingApplicationRequest, request: TypedRequest) {
    const parsed = createModelPricingApplicationBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid pricing application", undefined, { messageKey: "errors.badRequest" });
    const id = createId();
    const guard = await this.guard(
      request,
      Permission.RELAY_CHANNEL_SUBMIT,
      "quyan:relay:CreateMyModelPricingApplication",
      (p) => ownModelPricingApplicationArn(p, id),
      false,
    );
    const row = await this.repository.create(id, parsed.data.pricing, parsed.data.description, guard);
    await this.audit(row.id, request, "Model pricing application submitted");
    return this.dto(row);
  }

  async list(
    mine: boolean,
    query: { page?: number; pageSize?: number; reviewStatus?: ModelPricingApplicationStatus },
    request: TypedRequest,
  ) {
    const { page, pageSize, reviewStatus } = modelPricingApplicationQuerySchema.parse(query);
    const permission = mine ? Permission.RELAY_CHANNEL_SUBMIT : Permission.MODEL_PRICING_READ;
    const action = mine ? "quyan:relay:ListMyModelPricingApplications" : "quyan:model_pricing:ListApplications";
    const resource = (p: IamPrincipal, id: string) =>
      mine ? ownModelPricingApplicationArn(p, id) : managedModelPricingApplicationArn(id);
    const guard = await this.guard(request, permission, action, (p) => resource(p, "collection"), !mine);
    const result = await this.repository.list(
      mine ? guard.users.targetUserId : undefined,
      page,
      pageSize,
      reviewStatus,
    );
    for (const row of result.items)
      await this.authorize(request, permission, action, resource(guard.users.principal, row.id), guard.users.principal);
    await guard.users.recheck();
    return { ...result, items: result.items.map((row) => this.dto(row)) };
  }

  async review(id: string, input: ReviewModelPricingApplicationRequest, request: TypedRequest) {
    const parsed = reviewModelPricingApplicationBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid pricing review", undefined, { messageKey: "errors.badRequest" });
    const guard = await this.guard(
      request,
      Permission.MODEL_PRICING_UPDATE,
      "quyan:model_pricing:ReviewApplication",
      () => managedModelPricingApplicationArn(id),
      true,
    );
    const data = parsed.data;
    if (data.action === "approve")
      guard.authorizePrice = (modelId) =>
        this.authorize(
          request,
          Permission.MODEL_PRICING_UPDATE,
          "quyan:model_pricing:CreatePricing",
          modelId ? platformModelPricingArn(modelId) : platformModelPricingCollectionArn(),
          guard.users.principal,
        );
    const row = await this.repository.review(
      id,
      data.action,
      data.action === "approve" ? data.pricing : undefined,
      data.reason,
      guard,
    );
    await this.audit(row.id, request, `Model pricing application ${row.reviewStatus}`);
    return this.dto(row);
  }

  private async audit(id: string, request: TypedRequest, description: string) {
    await BusinessLogService.getInstance().logOperation({
      operationType: OperationType.MODEL_PRICING_UPDATE,
      operationCategory: OperationCategory.RELAY,
      actorUserId: request.user!.userId,
      targetResourceId: id,
      targetResourceType: "MODEL_PRICING_APPLICATION",
      description,
      success: true,
      ...buildBusinessLogRequestContext(request),
    });
  }
}
