import { Body, Controller, Get, Middlewares, Path, Post, Query, Request, Route, Security, Tags } from "@tsoa/runtime";
import { Permission } from "@quyan/shared";
import { CheckPermission, PermissionCheckMode } from "@/util/permission/permission-decorator";
import { iamCollectionAuthorizationMiddleware } from "@/iam/middleware/iam-authorization.middleware";
import { ramAccountResourceResolver } from "@/iam/request/resource-resolvers";
import {
  managedModelPricingApplicationCollectionResource,
  managedModelPricingApplicationResource,
} from "@/iam/resources/model-pricing-application-resources";
import { replayProtectionMiddleware } from "@/middleware/auth/replay-protection.middleware";
import { validateBody, validateParams, validateQuery } from "@/middleware/validation";
import { TwoFactorChallengeProtected, twoFactorChallengeMiddleware } from "@/util/two-factor-challenge-decorator";
import {
  createModelPricingApplicationBodySchema,
  reviewModelPricingApplicationBodySchema,
  modelPricingApplicationIdSchema,
  modelPricingApplicationQuerySchema,
} from "@/api/schema/relay/model-pricing-application.schema";
import { ModelPricingApplicationService } from "@/services/relay/model-pricing-application.service";
import type {
  CreateModelPricingApplicationRequest,
  ReviewModelPricingApplicationRequest,
  ModelPricingApplicationDto,
  ModelPricingApplicationListResponse,
  ModelPricingApplicationStatus,
} from "@/api/dto/relay/model-pricing-application.dto";
import type { TypedRequest } from "@/types/express";

@Route("v1/model-pricing/applications")
@Tags("Model Pricing Applications")
export class ModelPricingApplicationController extends Controller {
  private service = ModelPricingApplicationService.getInstance();

  @Post()
  @Security("jwt")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:CreateMyModelPricingApplication",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_CHANNEL_SUBMIT],
    }),
  )
  @Middlewares(replayProtectionMiddleware, validateBody(createModelPricingApplicationBodySchema))
  public async createModelPricingApplication(
    @Body() body: CreateModelPricingApplicationRequest,
    @Request() request: TypedRequest,
  ): Promise<ModelPricingApplicationDto> {
    return this.service.create(body, request);
  }

  @Get("mine")
  @Security("jwt")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListMyModelPricingApplications",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_CHANNEL_SUBMIT],
    }),
    validateQuery(modelPricingApplicationQuerySchema),
  )
  public async listMyModelPricingApplications(
    @Request() request: TypedRequest,
    @Query() page?: number,
    @Query() pageSize?: number,
    @Query() reviewStatus?: ModelPricingApplicationStatus,
  ): Promise<ModelPricingApplicationListResponse> {
    return this.service.list(true, { page, pageSize, reviewStatus }, request);
  }

  @Get()
  @Security("jwt")
  @CheckPermission(Permission.MODEL_PRICING_READ, PermissionCheckMode.ALL, "jwt", {
    action: "quyan:model_pricing:ListApplications",
    resourceKind: "collection",
    resource: managedModelPricingApplicationCollectionResource,
  })
  @Middlewares(validateQuery(modelPricingApplicationQuerySchema))
  public async listModelPricingApplications(
    @Request() request: TypedRequest,
    @Query() page?: number,
    @Query() pageSize?: number,
    @Query() reviewStatus?: ModelPricingApplicationStatus,
  ): Promise<ModelPricingApplicationListResponse> {
    return this.service.list(false, { page, pageSize, reviewStatus }, request);
  }

  @Post("{id}/review")
  @Security("jwt")
  @CheckPermission(Permission.MODEL_PRICING_UPDATE, PermissionCheckMode.ALL, "jwt", {
    action: "quyan:model_pricing:ReviewApplication",
    resourceKind: "single-resource",
    resource: managedModelPricingApplicationResource,
  })
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateParams(modelPricingApplicationIdSchema),
    validateBody(reviewModelPricingApplicationBodySchema),
  )
  public async reviewModelPricingApplication(
    @Path() id: string,
    @Body() body: ReviewModelPricingApplicationRequest,
    @Request() request: TypedRequest,
  ): Promise<ModelPricingApplicationDto> {
    return this.service.review(id, body, request);
  }
}
