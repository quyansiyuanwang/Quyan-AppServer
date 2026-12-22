import { Permission, RELAY_DIAGNOSTICS_WINDOW } from "@quyan/shared";
import { RelayTokenService } from "@/services/relay/relay-token.service";
import { relayRequestDiagnosticsQuerySchema } from "@/api/schema/relay/relay.schema";
import type { RelayRequestDiagnosticsPageDto, RelayRequestRouteTraceDto } from "@/api/dto/relay/relay.dto";
import { PlatformAiRequestLogListIamService } from "@/services/relay/platform-ai-request-log-list-iam.service";
import { ramAccountResourceResolver } from "@/iam/request/resource-resolvers";
import {
  iamAuthenticatedAuthorizationMiddleware,
  iamCollectionAuthorizationMiddleware,
} from "@/iam/middleware/iam-authorization.middleware";
import { platformAiRequestLogResourceResolver } from "@/iam/request/platform-ai-request-log-resource-resolvers";
import { PlatformAiRequestLogReadIamService } from "@/services/relay/platform-ai-request-log-read-iam.service";
import { Controller, Get, Middlewares, Path, Query, Request, Route, Security, Tags } from "@tsoa/runtime";
import type { TypedRequest } from "@/types/express";
import { validateParams, validateQuery } from "@/middleware/validation";
import {
  aiRequestLogListQuerySchema,
  aiRequestLogParamsSchema,
  aiRequestLogContentQuerySchema,
  aiRequestLogSearchQuerySchema,
  aiRequestLogAttemptsQuerySchema,
} from "@/api/schema/relay/ai-request-log.schema";
import type {
  AIRequestLogDetailDto,
  AIRequestLogListResponse,
  AIRequestLogMetadataDto,
  AIRequestLogContentPageDto,
  AIRequestLogSearchPageDto,
  AIRequestLogAttemptsPageDto,
  AIRequestLogContentSide,
  AIRequestLogContentView,
} from "@/api/dto/relay/ai-request-log.dto";
import type { AIRequestLogOutcome, AIRequestLogStage, AIRequestLogOmissionReason } from "@/constant/ai-request-log";
import { AIRequestLogService } from "@/services/relay/ai-request-log.service";
import { NotFoundError } from "@/util/errors";

@Route("v1/relay/ai-request-logs")
@Tags("Relay AI Request Logs")
export class AIRequestLogController extends Controller {
  private readonly service = AIRequestLogService.getInstance();
  private readonly iamLists = PlatformAiRequestLogListIamService.getInstance();
  private readonly iamReads = PlatformAiRequestLogReadIamService.getInstance();
  private get relayRequests() {
    return RelayTokenService.getInstance();
  }

  @Get("relay-records")
  @Security("jwt", ["relay:usage:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListRequestDiagnostics",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_REQUEST_DIAGNOSTICS_READ],
    }),
    validateQuery(relayRequestDiagnosticsQuerySchema),
  )
  public async relayRecords(
    @Request() request: TypedRequest,
    @Query() page?: number,
    @Query() pageSize?: number,
    @Query() requestId?: string,
    @Query() keyword?: string,
    @Query() outcome?: "success" | "client-error" | "server-error",
    @Query() startDate?: string,
    @Query() endDate?: string,
  ): Promise<RelayRequestDiagnosticsPageDto> {
    return this.relayRequests.getRequestDiagnostics(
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
      RELAY_DIAGNOSTICS_WINDOW.liveHours,
    );
  }

  @Get("relay-records/{relayTokenId}/{requestId}")
  @Security("jwt", ["relay:usage:read"])
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ListRequestDiagnostics",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
      legacyPermissions: [Permission.RELAY_REQUEST_DIAGNOSTICS_READ],
    }),
  )
  public async relayRecord(
    @Request() request: TypedRequest,
    @Path() relayTokenId: string,
    @Path() requestId: string,
  ): Promise<RelayRequestRouteTraceDto> {
    return this.relayRequests.getRequestRouteTrace(request.user!.userId, requestId, request, relayTokenId, false);
  }

  @Get("relay-records/{relayTokenId}/{requestId}/route-trace")
  @Security("jwt", ["relay:usage:read"])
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
  public async relayRecordRouteTrace(
    @Request() request: TypedRequest,
    @Path() relayTokenId: string,
    @Path() requestId: string,
  ): Promise<RelayRequestRouteTraceDto> {
    return this.relayRequests.getRequestRouteTrace(request.user!.userId, requestId, request, relayTokenId);
  }

  @Get()
  @Security("jwt")
  @Middlewares(
    iamCollectionAuthorizationMiddleware({
      action: "quyan:relay:ai_request_log:ListLogs",
      resourceKind: "collection",
      resource: ramAccountResourceResolver,
    }),
  )
  @Middlewares(validateQuery(aiRequestLogListQuerySchema))
  public async list(
    @Request() request: TypedRequest,
    @Query() page: number = 1,
    @Query() pageSize: number = 20,
    @Query() user?: string,
    @Query() relayToken?: string,
    @Query() model?: string,
    @Query() requestFormat?: string,
    @Query() statusCode?: number,
    @Query() requestId?: string,
    @Query() keyword?: string,
    @Query() truncated?: boolean,
    @Query() startDate?: string,
    @Query() endDate?: string,
    @Query() outcome?: AIRequestLogOutcome,
    @Query() isStreaming?: boolean,
    @Query() failureStage?: AIRequestLogStage,
    @Query() ipAddress?: string,
    @Query() minDurationMs?: number,
    @Query() maxDurationMs?: number,
    @Query() bodyOmissionReason?: AIRequestLogOmissionReason,
  ): Promise<AIRequestLogListResponse> {
    const result = await this.iamLists.list(
      {
        page,
        pageSize,
        user,
        relayToken,
        model,
        requestFormat,
        statusCode,
        requestId,
        keyword,
        truncated,
        startDate: startDate ? new Date(startDate) : undefined,
        endDate: endDate ? new Date(endDate) : undefined,
        outcome,
        isStreaming,
        failureStage,
        ipAddress,
        minDurationMs,
        maxDurationMs,
        bodyOmissionReason,
      },
      request,
    );
    return { ...result, page, pageSize };
  }
  @Get("{id}/metadata")
  @Security("jwt")
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:relay:ai_request_log:GetMetadata",
      resourceKind: "single-resource",
      resource: platformAiRequestLogResourceResolver,
    }),
  )
  @Middlewares(validateParams(aiRequestLogParamsSchema))
  public async metadata(@Request() request: TypedRequest, @Path() id: string): Promise<AIRequestLogMetadataDto> {
    return this.iamReads.read("quyan:relay:ai_request_log:GetMetadata", id, request, () => this.service.metadata(id));
  }
  @Get("{id}/content")
  @Security("jwt")
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:relay:ai_request_log:GetContent",
      resourceKind: "single-resource",
      resource: platformAiRequestLogResourceResolver,
    }),
  )
  @Middlewares(validateParams(aiRequestLogParamsSchema), validateQuery(aiRequestLogContentQuerySchema))
  public async content(
    @Request() request: TypedRequest,
    @Path() id: string,
    @Query() side: AIRequestLogContentSide = "request",
    @Query() view: AIRequestLogContentView = "parsed",
    @Query() cursor?: string,
    @Query() locator?: string,
    @Query() pageSize?: number,
    @Query() offset?: number,
  ): Promise<AIRequestLogContentPageDto> {
    return this.iamReads.read("quyan:relay:ai_request_log:GetContent", id, request, () =>
      this.service.content(id, side, view, { cursor, locator, pageSize, offset }),
    );
  }
  @Get("{id}/search")
  @Security("jwt")
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:relay:ai_request_log:SearchContent",
      resourceKind: "single-resource",
      resource: platformAiRequestLogResourceResolver,
    }),
  )
  @Middlewares(validateParams(aiRequestLogParamsSchema), validateQuery(aiRequestLogSearchQuerySchema))
  public async search(
    @Request() request: TypedRequest,
    @Path() id: string,
    @Query() keyword: string,
    @Query() scope: AIRequestLogContentSide | "attempts" = "request",
    @Query() cursor?: string,
    @Query() pageSize?: number,
  ): Promise<AIRequestLogSearchPageDto> {
    return this.iamReads.read(
      "quyan:relay:ai_request_log:SearchContent",
      id,
      request,
      () => this.service.search(id, scope, keyword, { cursor, pageSize }),
      scope === "attempts",
    );
  }
  @Get("{id}/attempts")
  @Security("jwt")
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:relay:ai_request_log:GetAttempts",
      resourceKind: "single-resource",
      resource: platformAiRequestLogResourceResolver,
    }),
  )
  @Middlewares(validateParams(aiRequestLogParamsSchema), validateQuery(aiRequestLogAttemptsQuerySchema))
  public async attempts(
    @Request() request: TypedRequest,
    @Path() id: string,
    @Query() cursor?: string,
    @Query() pageSize?: number,
  ): Promise<AIRequestLogAttemptsPageDto> {
    return this.iamReads.read("quyan:relay:ai_request_log:GetAttempts", id, request, () =>
      this.service.attempts(id, { cursor, pageSize }),
    );
  }
  /** Compatibility entry point. New UI uses metadata/content instead. */
  @Get("{id}")
  @Security("jwt")
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:relay:ai_request_log:GetLog",
      resourceKind: "single-resource",
      resource: platformAiRequestLogResourceResolver,
    }),
  )
  @Middlewares(validateParams(aiRequestLogParamsSchema))
  public async detail(@Request() request: TypedRequest, @Path() id: string): Promise<AIRequestLogDetailDto> {
    return this.iamReads.read("quyan:relay:ai_request_log:GetLog", id, request, async () => {
      const log = await this.service.findById(id);
      if (!log)
        throw new NotFoundError("AI request log not found", undefined, { messageKey: "relay.aiRequestLogNotFound" });
      return log;
    });
  }
}
