import { HttpStatusCode } from "axios";
import type { ErrorResponse } from "@/api/response";
import { iamCollectionAuthorizationMiddleware } from "@/iam/middleware/iam-authorization.middleware";
import { ramAccountResourceResolver } from "@/iam/request/resource-resolvers";
import type { RelayCompositionPreviewDto, RelayCompositionPreviewRequest } from "@/api/dto/relay/relay.dto";
import { relayCompositionPreviewBodySchema } from "@/api/schema/relay/relay.schema";
import type { RelayCompositionCandidatesDto } from "@/api/dto/relay/relay.dto";
import { relayCompositionCandidatesQuerySchema } from "@/api/schema/relay/relay.schema";
import {
  Get,
  Post,
  Delete,
  Put,
  Patch,
  Path,
  Route,
  Security,
  Tags,
  Controller,
  Request,
  Body,
  Query,
  Middlewares,
  Response,
} from "@tsoa/runtime";
import { RelayTokenService } from "@/services/relay/relay-token.service";
import { RelayTokenModelMappingService } from "@/services/relay/relay-token-model-mapping.service";
import type {
  RelayTokenModelMappingPreviewRequest,
  RelayTokenModelMappingPreviewDto,
  RelayTokenModelMappingChannelOptionsRequest,
  RelayTokenModelMappingChannelOptionsDto,
} from "@/api/dto/relay/relay-token-model-mapping.dto";
import {
  relayTokenModelMappingPreviewBodySchema,
  relayTokenModelMappingChannelOptionsBodySchema,
} from "@/api/schema/relay/relay-token-model-mapping.schema";
import type {
  BatchDeleteRelayTokensRequest,
  BatchDuplicateRelayTokensRequest,
  BatchRelayTokensResultDto,
  BatchSetRelayTokenStatusRequest,
  BatchRelayTokenContentSafetyRequest,
  CreateRelayTokenDto,
  DuplicateRelayTokenRequest,
  ExportRelayTokensRequest,
  ImportRelayTokensRequest,
  ImportRelayTokensResponse,
  RelayTokenExportResponse,
  UpdateRelayTokenDto,
  UpdateRelayTokenChannelDto,
  RelayTokenCurrentQuotaDto,
  RelayTokenCurrentQuotaQueryDto,
  RelayTokenDto,
  RelayTokenPageDto,
  RelayTokenUsageDetailDto,
  RelayTokenUsageSummaryBatchDto,
  RelayUsageStatsDto,
  RelayAvailableModelsMapDto,
  RelayTokenSwitchLogsDto,
  RelayTokenAvailableModelsDto,
  RelayRequestDiagnosticsPageDto,
  RelayRequestRouteTraceDto,
} from "@/api/dto/relay/relay.dto";
import { Permission } from "@/constant/permission";
import type { TypedRequest } from "@/types/express";
import {
  batchDeleteRelayTokensBodySchema,
  batchDuplicateRelayTokensBodySchema,
  batchSetRelayTokenStatusBodySchema,
  batchRelayTokenContentSafetyBodySchema,
  createRelayTokenBodySchema,
  duplicateRelayTokenBodySchema,
  exportRelayTokensBodySchema,
  importRelayTokensBodySchema,
  relayTokenListQuerySchema,
  relayTokenIdParamsSchema,
  relayTokenUsageDetailQuerySchema,
  relayTokenSwitchLogsQuerySchema,
  relayTokenUsageQuerySchema,
  relayTokenUsageSummaryQuerySchema,
  relayRequestDiagnosticsQuerySchema,
  updateRelayTokenBodySchema,
  updateRelayTokenChannelBodySchema,
} from "@/api/schema/relay/relay.schema";
import { validateBody, validateParams, validateQuery } from "@/middleware/validation";
import { replayProtectionMiddleware } from "@/middleware/auth/replay-protection.middleware";
import { TwoFactorChallengeProtected, twoFactorChallengeMiddleware } from "@/util/two-factor-challenge-decorator";
import { UnauthorizedError } from "@/util/errors";
import { setResponseMessageKey } from "@/util/response-wrapper";

@Route("v1/relay")
@Tags("Relay")
export class RelayController extends Controller {
  private relayTokenService = new RelayTokenService();

  @Post("tokens")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:create"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:CreateToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_CREATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateBody(createRelayTokenBodySchema),
  )
  async createToken(@Body() body: CreateRelayTokenDto, @Request() request: TypedRequest): Promise<RelayTokenDto> {
    return this.relayTokenService.generateToken(request.user!.userId, body, request);
  }

  @Post("tokens/export")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ExportTokens",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateBody(exportRelayTokensBodySchema))
  async exportTokens(
    @Body() body: ExportRelayTokensRequest,
    @Request() request: TypedRequest,
  ): Promise<RelayTokenExportResponse> {
    return this.relayTokenService.exportTokens(body, request.user!.userId, request);
  }

  @Post("tokens/import")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:create"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ImportTokens",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_CREATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateBody(importRelayTokensBodySchema),
  )
  async importTokens(
    @Body() body: ImportRelayTokensRequest,
    @Request() request: TypedRequest,
  ): Promise<ImportRelayTokensResponse> {
    return this.relayTokenService.importTokens(body, request.user!.userId, request);
  }

  @Get("tokens")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListTokens",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateQuery(relayTokenListQuerySchema))
  async listTokens(
    @Request() request: TypedRequest,
    @Query() page?: number,
    @Query() pageSize?: number,
    @Query() targetUserId?: string,
  ): Promise<RelayTokenPageDto> {
    return this.relayTokenService.listTokens(request.user!.userId, page, pageSize, targetUserId, request);
  }

  @Post("tokens/composition-preview")
  @Security("jwt", ["relay:token:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:PreviewTokenComposition",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateBody(relayCompositionPreviewBodySchema))
  async previewComposition(
    @Body() body: RelayCompositionPreviewRequest,
    @Request() request: TypedRequest,
  ): Promise<RelayCompositionPreviewDto> {
    return this.relayTokenService.previewComposition(request.user!.userId, body, request);
  }

  @Post("tokens/model-mapping-preview")
  @Security("jwt", ["relay:token:read", "relay:channel:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:PreviewTokenModelMapping",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
      alwaysEnforce: true,
    }),
  )
  @Middlewares(validateBody(relayTokenModelMappingPreviewBodySchema))
  async previewTokenModelMapping(
    @Body() body: RelayTokenModelMappingPreviewRequest,
    @Request() request: TypedRequest,
  ): Promise<RelayTokenModelMappingPreviewDto> {
    return RelayTokenModelMappingService.getInstance().preview(request.user!.userId, body, request);
  }

  @Post("tokens/model-mapping-channel-options")
  @Security("jwt", ["relay:token:read", "relay:channel:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListTokenModelMappingChannelOptions",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
      alwaysEnforce: true,
    }),
  )
  @Middlewares(validateBody(relayTokenModelMappingChannelOptionsBodySchema))
  async tokenModelMappingChannelOptions(
    @Body() body: RelayTokenModelMappingChannelOptionsRequest,
    @Request() request: TypedRequest,
  ): Promise<RelayTokenModelMappingChannelOptionsDto> {
    return RelayTokenModelMappingService.getInstance().channelOptions(request.user!.userId, body, request);
  }

  @Get("tokens/composition-candidates")
  @Security("jwt", ["relay:token:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListTokenCompositionCandidates",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateQuery(relayCompositionCandidatesQuerySchema))
  async compositionCandidates(
    @Request() request: TypedRequest,
    @Query() page?: number,
    @Query() pageSize?: number,
    @Query() search?: string,
    @Query() editingTokenId?: string,
    @Query() selectedIds?: string,
    @Query() targetUserId?: string,
  ): Promise<RelayCompositionCandidatesDto> {
    return this.relayTokenService.compositionCandidates(
      request.user!.userId,
      page,
      pageSize,
      search,
      editingTokenId,
      selectedIds,
      targetUserId,
      request,
    );
  }

  @Get("tokens/usage-summaries")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:GetTokenUsage",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateQuery(relayTokenUsageSummaryQuerySchema))
  async getUsageSummaries(
    @Request() request: TypedRequest,
    @Query() tokenIds?: string,
    @Query() startDate?: string,
    @Query() endDate?: string,
    @Query() targetUserId?: string,
  ): Promise<RelayTokenUsageSummaryBatchDto> {
    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;
    const parsedTokenIds = tokenIds
      ?.split(",")
      .map((item) => item.trim())
      .filter(Boolean);

    return this.relayTokenService.getUsageSummaries(
      request.user!.userId,
      parsedTokenIds,
      start,
      end,
      targetUserId,
      request,
    );
  }

  @Get("tokens/current/quota-summary")
  @Security("relay-token")
  @Middlewares(validateQuery(relayTokenUsageQuerySchema))
  async getCurrentTokenQuotaSummary(
    @Request() request: TypedRequest,
    @Query() startDate?: string,
    @Query() endDate?: string,
    @Query() windowHours?: number,
    @Query() resetAt?: string,
    @Query() timezoneOffsetMinutes?: number,
  ): Promise<RelayTokenCurrentQuotaDto> {
    if (!request.relayToken)
      throw new UnauthorizedError("This endpoint requires a relay token", undefined, {
        messageKey: "relay.tokenRequired",
      });

    const query: RelayTokenCurrentQuotaQueryDto = {
      startDate,
      endDate,
      windowHours,
      resetAt,
      timezoneOffsetMinutes,
    };

    return this.relayTokenService.getCurrentTokenQuotaSummary(request.relayToken, query);
  }

  @Get("tokens/{id}")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:GetToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateParams(relayTokenIdParamsSchema))
  async getToken(
    @Path() id: string,
    @Request() request: TypedRequest,
    @Query() targetUserId?: string,
  ): Promise<RelayTokenDto> {
    return this.relayTokenService.getToken(id, request.user!.userId, targetUserId, request);
  }

  @Delete("tokens/{id}")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:delete"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:DeleteToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_DELETE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateParams(relayTokenIdParamsSchema),
  )
  async deleteToken(@Path() id: string, @Request() request: TypedRequest, @Query() targetUserId?: string) {
    await this.relayTokenService.revokeToken(id, request.user!.userId, request, targetUserId);
    setResponseMessageKey(request, "relay.tokenDeleted");
    return { message: "Token删除成功" };
  }

  @Put("tokens/{id}/channel")
  @Security("jwt", ["relay:token:update"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:UpdateTokenChannel",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_UPDATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateParams(relayTokenIdParamsSchema),
    validateBody(updateRelayTokenChannelBodySchema),
  )
  async updateTokenChannel(
    @Path() id: string,
    @Body() body: UpdateRelayTokenChannelDto,
    @Request() request: TypedRequest,
  ): Promise<RelayTokenDto> {
    return this.relayTokenService.updateTokenChannel(id, request.user!.userId, body, request, body.targetUserId);
  }

  @Put("tokens/{id}")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:update"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:UpdateToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_UPDATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateParams(relayTokenIdParamsSchema),
    validateBody(updateRelayTokenBodySchema),
  )
  async updateToken(
    @Path() id: string,
    @Body() body: UpdateRelayTokenDto,
    @Request() request: TypedRequest,
  ): Promise<RelayTokenDto> {
    return this.relayTokenService.updateToken(id, request.user!.userId, body, request, body.targetUserId);
  }

  @Post("tokens/batch/duplicate")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:create"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:DuplicateToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_CREATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateBody(batchDuplicateRelayTokensBodySchema),
  )
  async batchDuplicateTokens(
    @Body() body: BatchDuplicateRelayTokensRequest,
    @Request() request: TypedRequest,
  ): Promise<RelayTokenDto[]> {
    return this.relayTokenService.batchDuplicateTokens(body.ids, request.user!.userId, request, body.targetUserId);
  }

  @Post("tokens/{id}/duplicate")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:create"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:DuplicateToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_CREATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateParams(relayTokenIdParamsSchema),
    validateBody(duplicateRelayTokenBodySchema),
  )
  async duplicateToken(
    @Path() id: string,
    @Body() body: DuplicateRelayTokenRequest,
    @Request() request: TypedRequest,
  ): Promise<RelayTokenDto> {
    return this.relayTokenService.duplicateToken(id, body, request.user!.userId, request);
  }

  @Post("tokens/{id}/refresh")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:update"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:RefreshToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_UPDATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateParams(relayTokenIdParamsSchema),
  )
  async refreshToken(@Path() id: string, @Request() request: TypedRequest): Promise<RelayTokenDto> {
    return this.relayTokenService.refreshToken(id, request.user!.userId, request);
  }

  @Patch("tokens/{id}/toggle")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:update"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:SetTokenStatus",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_UPDATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateParams(relayTokenIdParamsSchema),
  )
  async toggleTokenStatus(
    @Path() id: string,
    @Request() request: TypedRequest,
    @Query() targetUserId?: string,
  ): Promise<RelayTokenDto> {
    return this.relayTokenService.toggleTokenStatus(id, request.user!.userId, request, targetUserId);
  }

  @Patch("tokens/batch/status")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:update"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:SetTokenStatus",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_UPDATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateBody(batchSetRelayTokenStatusBodySchema),
  )
  async batchSetTokenStatus(
    @Body() body: BatchSetRelayTokenStatusRequest,
    @Request() request: TypedRequest,
  ): Promise<BatchRelayTokensResultDto> {
    return this.relayTokenService.batchSetTokenStatus(body, request.user!.userId, request);
  }

  @Post("tokens/batch/content-safety")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:update"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:SetTokenContentSafety",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_UPDATE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateBody(batchRelayTokenContentSafetyBodySchema),
  )
  async batchContentSafety(
    @Body() body: BatchRelayTokenContentSafetyRequest,
    @Request() request: TypedRequest,
  ): Promise<BatchRelayTokensResultDto> {
    return this.relayTokenService.batchContentSafety(body, request.user!.userId, request);
  }

  @Post("tokens/batch/delete")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:token:delete"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:DeleteToken",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_DELETE],
    }),
  )
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
    replayProtectionMiddleware,
    validateBody(batchDeleteRelayTokensBodySchema),
  )
  async batchDeleteTokens(
    @Body() body: BatchDeleteRelayTokensRequest,
    @Request() request: TypedRequest,
  ): Promise<BatchRelayTokensResultDto> {
    return this.relayTokenService.batchDeleteTokens(body, request.user!.userId, request);
  }

  @Get("tokens/{id}/usage")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:usage:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:GetTokenUsage",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateParams(relayTokenIdParamsSchema), validateQuery(relayTokenUsageQuerySchema))
  async getUsage(
    @Path() id: string,
    @Request() request: TypedRequest,
    @Query() startDate?: string,
    @Query() endDate?: string,
    @Query() targetUserId?: string,
  ): Promise<RelayUsageStatsDto> {
    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;
    return this.relayTokenService.getUsageStats(id, request.user!.userId, start, end, targetUserId, request);
  }

  @Get("tokens/{id}/usage-summary")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:usage:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:GetTokenUsage",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateParams(relayTokenIdParamsSchema), validateQuery(relayTokenUsageDetailQuerySchema))
  async getUsageSummary(
    @Path() id: string,
    @Request() request: TypedRequest,
    @Query() startDate?: string,
    @Query() endDate?: string,
    @Query() limit?: number,
    @Query() offset?: number,
    @Query() targetUserId?: string,
  ): Promise<RelayTokenUsageDetailDto> {
    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;
    return this.relayTokenService.getUsageSummary(
      id,
      request.user!.userId,
      start,
      end,
      limit,
      offset,
      targetUserId,
      request,
    );
  }

  /** @deprecated Use the AI request logs relay-records API. */
  @Get("request-diagnostics")
  @Security("jwt", ["relay:usage:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListRequestDiagnostics",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_REQUEST_DIAGNOSTICS_READ],
    }),
  )
  @Middlewares(validateQuery(relayRequestDiagnosticsQuerySchema))
  async getRequestDiagnostics(
    @Request() request: TypedRequest,
    @Query() page?: number,
    @Query() pageSize?: number,
    @Query() requestId?: string,
    @Query() keyword?: string,
    @Query() outcome?: "success" | "client-error" | "server-error",
    @Query() startDate?: string,
    @Query() endDate?: string,
  ): Promise<RelayRequestDiagnosticsPageDto> {
    return this.relayTokenService.getRequestDiagnostics(
      request.user!.userId,
      {
        page,
        pageSize,
        requestId,
        keyword,
        outcome,
        startDate,
        endDate,
      },
      request,
    );
  }

  /** @deprecated Use the token-scoped AI request logs route-trace API. */
  @Get("request-diagnostics/{requestId}/route-trace")
  @Security("jwt", ["relay:usage:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:GetRequestRouteTrace",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [
        Permission.RELAY_REQUEST_DIAGNOSTICS_READ,
        Permission.RELAY_REQUEST_ROUTE_TRACE_READ,
        Permission.RELAY_CHANNEL_POOL_METADATA_READ,
      ],
    }),
  )
  async getRequestRouteTrace(
    @Path() requestId: string,
    @Request() request: TypedRequest,
  ): Promise<RelayRequestRouteTraceDto> {
    return this.relayTokenService.getRequestRouteTrace(request.user!.userId, requestId, request);
  }

  @Get("available-models")
  @Security("jwt", ["relay:channel:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListAvailableModels",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  async getAvailableModels(@Request() request: TypedRequest): Promise<RelayAvailableModelsMapDto> {
    return this.relayTokenService.getAvailableModels(request.user!.userId, request);
  }

  @Get("tokens/{id}/switch-logs")
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Security("jwt", ["relay:usage:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:GetTokenSwitchLogs",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateParams(relayTokenIdParamsSchema), validateQuery(relayTokenSwitchLogsQuerySchema))
  async getTokenSwitchLogs(
    @Path() id: string,
    @Request() request: TypedRequest,
    @Query() limit?: number,
    @Query() targetUserId?: string,
  ): Promise<RelayTokenSwitchLogsDto> {
    return this.relayTokenService.getSwitchLogs(id, request.user!.userId, limit, targetUserId, request);
  }

  @Get("tokens/{id}/available-models")
  @Security("jwt", ["relay:channel:read"])
  @Response<ErrorResponse>(HttpStatusCode.Unauthorized, "Authentication required")
  @Response<ErrorResponse>(HttpStatusCode.Forbidden, "Permission denied")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:GetTokenAvailableModels",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_TOKEN_READ],
    }),
  )
  @Middlewares(validateParams(relayTokenIdParamsSchema))
  async getTokenAvailableModels(
    @Path() id: string,
    @Request() request: TypedRequest,
    @Query() targetUserId?: string,
  ): Promise<RelayTokenAvailableModelsDto> {
    return this.relayTokenService.getTokenAvailableModels(id, request.user!.userId, targetUserId, request);
  }
}
