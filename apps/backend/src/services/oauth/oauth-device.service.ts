import { createHash, randomBytes, randomInt } from "node:crypto";
import type { OAuthClient } from "@prisma/client";
import type {
  OAuthDeviceAuthorizationDto,
  OAuthDeviceAuthorizationResponseDto,
  OAuthDevicePreviewDto,
  OAuthDeviceSessionListDto,
} from "@/api/dto/oauth/oauth-device.dto";
import type { OAuthTokenResponseDto } from "@/api/dto/oauth/oauth.dto";
import { OAuthDeviceRepository } from "@/store/oauth/oauth-device.repository";
import { OAuthAuthorizationRepository } from "@/store/oauth/oauth-authorization.repository";
import { isOfficialDeviceClient } from "@/constant/system-oauth-clients";
import { ConfigService } from "@/services/system/config.service";
import { env } from "@/config/env";
import { BadRequestError, NotFoundError } from "@/util/errors";
import { oauthScopeService } from "./oauth-scope.service";
import { OAuthProtocolError } from "./oauth-protocol-error";
import { DEVICE_LOGIN_POLICY as policy } from "./device-login-policy";

export const hashDeviceCredential = (value: string) => createHash("sha256").update(value).digest("hex");
export const normalizeDeviceUserCode = (value: string) => value.toUpperCase().replace(/[\s-]/g, "");
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : [];

export class OAuthDeviceService {
  private static instance: OAuthDeviceService;
  static getInstance() {
    return (this.instance ??= new OAuthDeviceService());
  }
  constructor(
    private readonly repository = OAuthDeviceRepository.getInstance(),
    private readonly clients = OAuthAuthorizationRepository.getInstance(),
  ) {}
  private async requireClient(clientId: string): Promise<OAuthClient> {
    const client = await this.clients.findClientByClientId(clientId);
    if (!client || !isOfficialDeviceClient(client)) {
      throw new OAuthProtocolError(400, "unauthorized_client", "Device authorization is not enabled for this client");
    }
    return client;
  }
  async authorize(body: OAuthDeviceAuthorizationDto): Promise<OAuthDeviceAuthorizationResponseDto> {
    const client = await this.requireClient(body.client_id);
    const allowed = strings(client.scopes);
    const scopes = body.scope?.trim() ? [...new Set(body.scope.trim().split(/\s+/))] : allowed;
    if (scopes.some((scope) => !allowed.includes(scope)))
      throw new OAuthProtocolError(400, "invalid_scope", "Invalid scope");
    const config = await ConfigService.getInstance().getSocialAuthConfig();
    // The configured authentication website is authoritative; never use request Host.
    const uri = new URL("/oauth/device", config.frontendBaseUrl || env.auth.webAuthn.origins[0]);
    const deviceCode = randomBytes(32).toString("hex");
    let userCode = "";
    for (let i = 0; i < policy.userCodeLength; i++)
      userCode += policy.userCodeAlphabet[randomInt(policy.userCodeAlphabet.length)];
    userCode = `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
    const now = Date.now();
    await this.repository.create({
      oauthClientId: client.id,
      deviceCodeHash: hashDeviceCredential(deviceCode),
      userCodeHash: hashDeviceCredential(normalizeDeviceUserCode(userCode)),
      scopes,
      deviceName: body.device_name?.trim() || client.name,
      expiresAt: new Date(now + policy.authorizationLifetimeSeconds * 1000),
      nextPollAt: new Date(now + policy.pollIntervalSeconds * 1000),
      intervalSeconds: policy.pollIntervalSeconds,
    });
    const verificationUri = uri.toString();
    uri.searchParams.set("user_code", userCode);
    return {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: verificationUri,
      verification_uri_complete: uri.toString(),
      expires_in: policy.authorizationLifetimeSeconds,
      interval: policy.pollIntervalSeconds,
    };
  }
  private invalidAuthorization(): never {
    throw new BadRequestError("Device authorization is invalid or expired", undefined, {
      messageKey: "oauth.deviceAuthorizationInvalid",
    });
  }
  private async authorization(userCode: string) {
    const normalized = normalizeDeviceUserCode(userCode);
    if (
      normalized.length !== policy.userCodeLength ||
      [...normalized].some((c) => !policy.userCodeAlphabet.includes(c))
    )
      this.invalidAuthorization();
    const record = await this.repository.findByUserCode(hashDeviceCredential(normalized));
    if (
      !record ||
      record.status !== 1 ||
      record.decision !== "pending" ||
      record.consumedAt ||
      record.expiresAt.getTime() <= Date.now()
    )
      this.invalidAuthorization();
    if (!isOfficialDeviceClient(record.oauthClient)) this.invalidAuthorization();
    return record;
  }
  async preview(userId: string, userCode: string): Promise<OAuthDevicePreviewDto> {
    const record = await this.authorization(userCode);
    const scopes = strings(record.scopes);
    const details = await oauthScopeService.buildAuthorizationDetails(userId, scopes, []);
    return {
      client: {
        clientId: record.oauthClient.clientId,
        name: record.oauthClient.name,
        description: record.oauthClient.description ?? undefined,
      },
      deviceName: record.deviceName,
      userCode: normalizeDeviceUserCode(userCode).replace(/^(.{4})/, "$1-"),
      requestedScopes: scopes,
      ...details,
      expiresAt: record.expiresAt.toISOString(),
    };
  }
  async decide(userId: string, userCode: string, approve: boolean) {
    const record = await this.authorization(userCode);
    if (approve) {
      const scopes = strings(record.scopes);
      if (scopes.some((scope) => !strings(record.oauthClient.scopes).includes(scope))) this.invalidAuthorization();
      await oauthScopeService.normalizeAndAssertGrantable(userId, scopes);
    }
    if (!(await this.repository.decide(record, userId, approve))) this.invalidAuthorization();
    return { status: approve ? ("approved" as const) : ("denied" as const) };
  }
  async exchange(clientId: string | undefined, deviceCode: string | undefined): Promise<OAuthTokenResponseDto> {
    if (!clientId || !deviceCode)
      throw new OAuthProtocolError(400, "invalid_request", "Missing client_id or device_code");
    const client = await this.requireClient(clientId);
    const record = await this.repository.findByDeviceCode(hashDeviceCredential(deviceCode));
    if (!record || record.oauthClientId !== client.id || record.status !== 1 || record.consumedAt)
      throw new OAuthProtocolError(400, "invalid_grant", "Invalid device code");
    const now = new Date();
    if (record.expiresAt <= now) throw new OAuthProtocolError(400, "expired_token", "Device code has expired");
    if (record.decision === "denied")
      throw new OAuthProtocolError(400, "access_denied", "Device authorization was denied");
    const polling = await this.repository.poll(record, now);
    if (polling !== "ready") throw new OAuthProtocolError(400, "slow_down", "Increase the polling interval");
    if (record.decision !== "approved" || !record.userId)
      throw new OAuthProtocolError(400, "authorization_pending", "Authorization is pending");
    await this.requireUser(record.userId);
    const scopes = await this.effectiveScopes(record.userId, strings(record.scopes), client);
    const { response, pair } = this.tokenPair(client.id, record.userId, scopes);
    if (!(await this.repository.redeem(record, pair)))
      throw new OAuthProtocolError(400, "invalid_grant", "Device code was already consumed or invalidated");
    return response;
  }
  private async requireUser(userId: string) {
    const user = await this.repository.findUser(userId);
    if (user?.status !== 1) throw new OAuthProtocolError(400, "invalid_grant", "Account is unavailable");
  }
  async effectiveScopes(userId: string, snapshot: string[], client: OAuthClient) {
    const grantable = new Set(
      (await oauthScopeService.listForUser(userId)).filter((s) => s.grantable).map((s) => s.scope),
    );
    return snapshot.filter((scope) => strings(client.scopes).includes(scope) && grantable.has(scope));
  }
  /** Returns null for legacy OAuth refresh tokens, preserving their existing behavior. */
  async refresh(client: OAuthClient, rawToken: string): Promise<OAuthTokenResponseDto | null> {
    const stored = await this.repository.findRefresh(hashDeviceCredential(rawToken));
    if (!stored?.deviceSessionId) return null;
    if (stored.oauthClientId !== client.id)
      throw new OAuthProtocolError(400, "invalid_grant", "Token does not belong to this client");
    await this.requireClient(client.clientId);
    const session = stored.deviceSession;
    if (stored.revokedAt) {
      await this.repository.revoke(stored.deviceSessionId, stored.userId);
      throw new OAuthProtocolError(400, "invalid_grant", "Refresh token reuse detected");
    }
    if (
      !session ||
      session.revokedAt ||
      session.status !== 1 ||
      session.idleExpiresAt.getTime() <= Date.now() ||
      stored.expiresAt.getTime() <= Date.now() ||
      stored.status !== 1
    )
      throw new OAuthProtocolError(400, "invalid_grant", "Device session has expired or was revoked");
    await this.requireUser(stored.userId);
    const scopes = await this.effectiveScopes(stored.userId, strings(session.scopes), client);
    const { response, pair } = this.tokenPair(client.id, stored.userId, scopes);
    if (!(await this.repository.rotate(stored.id, session.id, pair)))
      throw new OAuthProtocolError(400, "invalid_grant", "Device refresh was invalidated");
    return response;
  }
  private tokenPair(oauthClientId: string, userId: string, scopes: string[]) {
    const access = `oat_${randomBytes(32).toString("hex")}`;
    const refresh = `ort_${randomBytes(32).toString("hex")}`;
    const now = Date.now();
    return {
      response: {
        access_token: access,
        refresh_token: refresh,
        token_type: "Bearer" as const,
        expires_in: policy.accessLifetimeSeconds,
        scope: scopes.join(" "),
      },
      pair: {
        oauthClientId,
        userId,
        scopes,
        accessTokenHash: hashDeviceCredential(access),
        accessTokenJti: randomBytes(16).toString("hex"),
        accessTokenExpiresAt: new Date(now + policy.accessLifetimeSeconds * 1000),
        refreshTokenHash: hashDeviceCredential(refresh),
        refreshTokenExpiresAt: new Date(now + policy.idleLifetimeSeconds * 1000),
      },
    };
  }
  createDeviceTokenPair(client: OAuthClient, userId: string, scopes: string[]) {
    return this.tokenPair(client.id, userId, scopes);
  }
  async revokeByToken(clientId: string, rawToken: string) {
    const stored = await this.repository.findRefresh(hashDeviceCredential(rawToken));
    if (stored?.deviceSessionId && stored.oauthClientId === clientId)
      await this.repository.revoke(stored.deviceSessionId, stored.userId);
  }
  async list(userId: string, page: number, pageSize: number): Promise<OAuthDeviceSessionListDto> {
    const { items, total } = await this.repository.list(userId, page, pageSize);
    return {
      items: items.map((s) => ({
        id: s.id,
        deviceName: s.deviceName,
        clientName: s.oauthClient.name,
        scopes: strings(s.scopes),
        grantedAt: s.grantedAt.toISOString(),
        lastUsedAt: s.lastUsedAt.toISOString(),
        idleExpiresAt: s.idleExpiresAt.toISOString(),
        revokedAt: s.revokedAt?.toISOString() ?? null,
      })),
      total,
      page,
      pageSize,
    };
  }
  async revoke(userId: string, id: string) {
    if (!(await this.repository.revoke(id, userId)))
      throw new NotFoundError("Device session not found", undefined, { messageKey: "oauth.deviceSessionNotFound" });
    return { revoked: true as const };
  }
}
