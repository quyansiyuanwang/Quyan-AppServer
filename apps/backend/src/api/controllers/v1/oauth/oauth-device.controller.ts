import {
  Body,
  Controller,
  Delete,
  Get,
  Middlewares,
  Path,
  Post,
  Query,
  Request,
  Route,
  Security,
  Tags,
} from "@tsoa/runtime";
import type { TypedRequest } from "@/types/express";
import type {
  OAuthDeviceAuthorizationDto,
  OAuthDeviceAuthorizationResponseDto,
  OAuthDeviceDecisionDto,
  OAuthDeviceDecisionResponseDto,
  OAuthDevicePreviewDto,
  OAuthDevicePreviewRequestDto,
  OAuthDeviceSessionListDto,
} from "@/api/dto/oauth/oauth-device.dto";
import type { OAuthErrorResponseDto, OAuthRevokeTokenResponseDto } from "@/api/dto/oauth/oauth.dto";
import { iamAuthenticatedAuthorizationMiddleware } from "@/iam/middleware/iam-authorization.middleware";
import { iamAuthenticatedUserResourceResolver } from "@/iam/request/resource-resolvers";
import { OAuthDeviceService } from "@/services/oauth/oauth-device.service";
import { OAuthProtocolError } from "@/services/oauth/oauth-protocol-error";
import { skipResponseWrapper } from "@/util/response-wrapper";
import { ReplayProtected, replayProtectionMiddleware } from "@/util/replay-protected-decorator";
import { TwoFactorChallengeProtected, twoFactorChallengeMiddleware } from "@/util/two-factor-challenge-decorator";
import { oauthDeviceRateLimit } from "@/middleware/oauth-device-rate-limit";
import { oauthProtocolValidation } from "@/middleware/oauth-protocol-validation";
import { oauthDeviceAuthorizationSchema } from "@/api/schema/oauth/oauth-device.schema";
import BusinessLogService from "@/services/system/businesslog.service";
import { OperationCategory, OperationType } from "@/constant/operation-type";
import { extractClientIp } from "@/util/ip-extractor";
import { z } from "zod";

@Route("v1/oauth/device")
@Tags("OAuth 2.0 Device Authorization")
export class OAuthDeviceController extends Controller {
  private readonly service = OAuthDeviceService.getInstance();

  @Post("authorization")
  @Middlewares(oauthDeviceRateLimit(true), oauthProtocolValidation(oauthDeviceAuthorizationSchema))
  public async deviceAuthorization(
    @Request() request: TypedRequest,
    @Body() body: OAuthDeviceAuthorizationDto,
  ): Promise<OAuthDeviceAuthorizationResponseDto | OAuthErrorResponseDto> {
    skipResponseWrapper(request);
    this.setHeader("Cache-Control", "no-store");
    try {
      return await this.service.authorize(body);
    } catch (error) {
      if (error instanceof OAuthProtocolError) {
        this.setStatus(error.statusCode);
        return { error: error.error, error_description: error.errorDescription };
      }
      throw error;
    }
  }

  @Post("preview")
  @Security("jwt")
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:oauth:GetDeviceAuthorizationPreview",
      resourceKind: "single-resource",
      resource: iamAuthenticatedUserResourceResolver,
    }),
    oauthDeviceRateLimit(false),
  )
  public async devicePreview(
    @Request() request: TypedRequest,
    @Body() body: OAuthDevicePreviewRequestDto,
  ): Promise<OAuthDevicePreviewDto> {
    this.setHeader("Cache-Control", "no-store");
    return this.service.preview(request.user!.userId, body.user_code);
  }

  @Post("decision")
  @Security("jwt")
  @ReplayProtected()
  @TwoFactorChallengeProtected({ purpose: "stepup", method: "code" })
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:oauth:DecideDeviceAuthorization",
      resourceKind: "single-resource",
      resource: iamAuthenticatedUserResourceResolver,
    }),
  )
  @Middlewares(
    replayProtectionMiddleware,
    oauthDeviceRateLimit(false),
    twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" }),
  )
  public async deviceDecision(
    @Request() request: TypedRequest,
    @Body() body: OAuthDeviceDecisionDto,
  ): Promise<OAuthDeviceDecisionResponseDto> {
    const result = await this.service.decide(request.user!.userId, body.user_code, body.approve);
    await this.audit(
      request,
      body.approve ? OperationType.LOGIN_SUCCESS : OperationType.LOGIN_FAILED,
      `Device authorization ${result.status}`,
    );
    return result;
  }

  @Get("sessions")
  @Security("jwt")
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:oauth:ListDeviceSessions",
      resourceKind: "single-resource",
      resource: iamAuthenticatedUserResourceResolver,
    }),
  )
  public async deviceSessions(
    @Request() request: TypedRequest,
    @Query() page: number = 1,
    @Query() pageSize: number = 20,
  ): Promise<OAuthDeviceSessionListDto> {
    const pagination = z
      .object({ page: z.number().int().min(1).max(100000), pageSize: z.number().int().min(1).max(100) })
      .parse({ page, pageSize });
    return this.service.list(request.user!.userId, pagination.page, pagination.pageSize);
  }

  @Delete("sessions/{id}")
  @Security("jwt")
  @ReplayProtected()
  @Middlewares(
    iamAuthenticatedAuthorizationMiddleware({
      action: "quyan:oauth:RevokeDeviceSession",
      resourceKind: "single-resource",
      resource: iamAuthenticatedUserResourceResolver,
    }),
  )
  @Middlewares(replayProtectionMiddleware)
  public async revokeDeviceSession(
    @Request() request: TypedRequest,
    @Path() id: string,
  ): Promise<OAuthRevokeTokenResponseDto> {
    const result = await this.service.revoke(request.user!.userId, id);
    await this.audit(request, OperationType.LOGOUT, "Device session revoked", id);
    return result;
  }
  private audit(request: TypedRequest, operationType: OperationType, description: string, id?: string) {
    return BusinessLogService.getInstance().logOperation({
      operationType,
      operationCategory: OperationCategory.AUTH,
      actorUserId: request.user!.userId,
      targetUserId: request.user!.userId,
      targetResourceId: id,
      targetResourceType: "oauth-device-session",
      description,
      success: true,
      ipAddress: extractClientIp(request),
    });
  }
}
