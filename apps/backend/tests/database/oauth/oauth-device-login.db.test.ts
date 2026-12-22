import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import type { Request } from "express";
import { prisma } from "@/config/database";
import { OAuthDeviceService, hashDeviceCredential } from "@/services/oauth/oauth-device.service";
import { OAuthAuthorizationService } from "@/services/oauth/oauth-authorization.service";
import { oauthScopeService } from "@/services/oauth/oauth-scope.service";
import { ConfigService } from "@/services/system/config.service";
import { DEVICE_LOGIN_POLICY as policy } from "@/services/oauth/device-login-policy";
import { SYSTEM_OAUTH_CLIENTS } from "@/constant/system-oauth-clients";
import { expressAuthentication } from "@/middleware/auth/auth_guard";
import { UserRepository } from "@/store/users/user.repository";
import { CustomCode } from "@quyan/shared";

const service = OAuthDeviceService.getInstance();
const oauth = OAuthAuthorizationService.getInstance();
let userId: string;
let clientId: string;
const request = { headers: {} } as Request;
const pkceVerifier = "fixture-android-pkce-verifier-with-sufficient-entropy";
const pkceChallenge = createHash("sha256").update(pkceVerifier).digest("base64url");
const newUser = () =>
  prisma.user.create({
    data: {
      username: `device-fixture-${randomUUID()}`,
      password: "test-only-hash",
      permissionAdds: [],
      permissionRemoves: [],
    },
  });
const authenticate = (access: string) =>
  expressAuthentication(
    { headers: { authorization: `Bearer ${access}` }, method: "GET", path: "/fixture", ip: "127.0.0.1" } as any,
    "jwt",
    ["profile"],
  );
const pollReady = (code: string) =>
  prisma.oAuthDeviceAuthorization.update({
    where: { deviceCodeHash: hashDeviceCredential(code) },
    data: { nextPollAt: new Date(0) },
  });
async function approved() {
  const auth = await service.authorize({
    client_id: "quyan-cli",
    scope: "profile relay:token:read",
    device_name: "Fixture workstation",
  });
  await service.decide(userId, auth.user_code, true);
  await pollReady(auth.device_code);
  return { auth, tokens: await service.exchange("quyan-cli", auth.device_code) };
}
beforeEach(async () => {
  vi.restoreAllMocks();
  await prisma.oAuthClient.deleteMany({ where: { clientId: "quyan-cli" } });
  userId = (await newUser()).id;
  clientId = (
    await prisma.oAuthClient.create({
      data: {
        userId,
        clientId: "quyan-cli",
        name: "Quyan CLI",
        clientType: "public",
        reviewStatus: "approved",
        isSystemClient: true,
        grantTypes: [...SYSTEM_OAUTH_CLIENTS.CLI.grantTypes],
        redirectUris: [],
        scopes: ["profile", "relay:token:read"],
      },
    })
  ).id;
  vi.spyOn(ConfigService.getInstance(), "getSocialAuthConfig").mockResolvedValue({
    frontendBaseUrl: "https://identity.example.test",
  } as any);
  vi.spyOn(oauthScopeService, "listForUser").mockResolvedValue(
    ["profile", "relay:token:read"].map((scope) => ({
      scope,
      grantable: true,
      kind: "identity",
      category: "identity",
      riskLevel: "normal",
      legacy: false,
      labelKey: "fixture",
      descriptionKey: "fixture",
      categoryKey: "fixture",
    })),
  );
  vi.spyOn(oauthScopeService, "normalizeAndAssertGrantable").mockImplementation(async (_userId, scopes) => scopes);
});

describe("OAuth device authorization and long-lived sessions", () => {
  it("stores only hashes, previews without approving, exchanges once and authenticates", async () => {
    const auth = await service.authorize({ client_id: "quyan-cli", scope: "profile", device_name: "Fixture device" });
    expect(auth.user_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(auth.verification_uri).toBe("https://identity.example.test/oauth/device");
    expect(auth.expires_in).toBe(600);
    const record = await prisma.oAuthDeviceAuthorization.findFirstOrThrow();
    expect(record.deviceCodeHash).not.toBe(auth.device_code);
    expect(record.userCodeHash).not.toContain(auth.user_code);
    expect(await service.preview(userId, auth.user_code.toLowerCase())).toMatchObject({
      requestedScopes: ["profile"],
      deviceName: "Fixture device",
    });
    expect(await prisma.oAuthDeviceSession.count()).toBe(0);
    await pollReady(auth.device_code);
    await expect(service.exchange("quyan-cli", auth.device_code)).rejects.toMatchObject({
      error: "authorization_pending",
    });
    await service.decide(userId, auth.user_code, true);
    await pollReady(auth.device_code);
    const tokens = await service.exchange("quyan-cli", auth.device_code);
    expect(tokens.expires_in).toBe(policy.accessLifetimeSeconds);
    await expect(authenticate(tokens.access_token)).resolves.toMatchObject({ userId });
    await expect(service.exchange("quyan-cli", auth.device_code)).rejects.toMatchObject({ error: "invalid_grant" });
    const session = await prisma.oAuthDeviceSession.findFirstOrThrow();
    expect(session.idleExpiresAt.getTime() - Date.now()).toBeGreaterThan((policy.idleLifetimeSeconds - 5) * 1000);
    expect(JSON.stringify(await service.list(userId, 1, 20))).not.toContain(tokens.refresh_token);
  });
  it("creates one revocable device session from an Android PKCE authorization code", async () => {
    await prisma.oAuthClient.deleteMany({ where: { clientId: SYSTEM_OAUTH_CLIENTS.ANDROID.clientId } });
    const android = await prisma.oAuthClient.create({
      data: {
        userId,
        clientId: SYSTEM_OAUTH_CLIENTS.ANDROID.clientId,
        name: SYSTEM_OAUTH_CLIENTS.ANDROID.name,
        clientType: "public",
        reviewStatus: "approved",
        isSystemClient: true,
        isPkceRequired: true,
        grantTypes: [...SYSTEM_OAUTH_CLIENTS.ANDROID.grantTypes],
        redirectUris: ["https://auth.example.test/oauth/android/callback"],
        scopes: ["profile"],
        accessTokenLifetime: 3600,
        refreshTokenLifetime: 604800,
      },
    });
    const authorize = {
      response_type: "code" as const,
      client_id: android.clientId,
      redirect_uri: "https://auth.example.test/oauth/android/callback",
      scope: "profile",
      state: "fixture-state",
      code_challenge: pkceChallenge,
      code_challenge_method: "S256" as const,
    };
    await expect(
      oauth.getAuthorizationPreview(userId, { ...authorize, code_challenge_method: "plain" }),
    ).rejects.toMatchObject({ messageKey: "oauth.pkceS256Required" });
    const decision = await oauth.decideAuthorization(userId, { ...authorize, approve: true });
    const code = new URL(decision.redirectTo).searchParams.get("code");
    expect(code).toBeTruthy();
    const token = await oauth.exchangeToken(request, {
      grant_type: "authorization_code",
      client_id: android.clientId,
      redirect_uri: authorize.redirect_uri,
      code: code!,
      code_verifier: pkceVerifier,
    });
    expect(token.expires_in).toBe(policy.accessLifetimeSeconds);
    const session = await prisma.oAuthDeviceSession.findFirstOrThrow({ where: { userId, oauthClientId: android.id } });
    expect(session.deviceName).toBe(SYSTEM_OAUTH_CLIENTS.ANDROID.name);
    await expect(authenticate(token.access_token)).resolves.toMatchObject({ userId });
    await expect(
      oauth.exchangeToken(request, {
        grant_type: "authorization_code",
        client_id: android.clientId,
        redirect_uri: authorize.redirect_uri,
        code: code!,
        code_verifier: pkceVerifier,
      }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
    await service.revoke(userId, session.id);
    await expect(authenticate(token.access_token)).rejects.toMatchObject({ statusCode: 401 });
  });
  it("returns slow_down and persists the increased polling interval", async () => {
    const auth = await service.authorize({ client_id: "quyan-cli" });
    await expect(service.exchange("quyan-cli", auth.device_code)).rejects.toMatchObject({ error: "slow_down" });
    expect(
      (
        await prisma.oAuthDeviceAuthorization.findUniqueOrThrow({
          where: { deviceCodeHash: hashDeviceCredential(auth.device_code) },
        })
      ).intervalSeconds,
    ).toBe(10);
  });
  it("handles rejection, expiration, invalid codes and disabled or unofficial clients", async () => {
    const denied = await service.authorize({ client_id: "quyan-cli" });
    await service.decide(userId, denied.user_code, false);
    await expect(service.exchange("quyan-cli", denied.device_code)).rejects.toMatchObject({ error: "access_denied" });
    const expired = await service.authorize({ client_id: "quyan-cli" });
    await prisma.oAuthDeviceAuthorization.update({
      where: { deviceCodeHash: hashDeviceCredential(expired.device_code) },
      data: { expiresAt: new Date(0) },
    });
    await expect(service.exchange("quyan-cli", expired.device_code)).rejects.toMatchObject({ error: "expired_token" });
    await expect(service.preview(userId, "0000-0000")).rejects.toMatchObject({ statusCode: 400 });
    await prisma.oAuthClient.update({ where: { id: clientId }, data: { isSystemClient: false } });
    await expect(service.authorize({ client_id: "quyan-cli" })).rejects.toMatchObject({ error: "unauthorized_client" });
    await prisma.oAuthClient.update({ where: { id: clientId }, data: { isSystemClient: true, status: 0 } });
    await expect(service.authorize({ client_id: "quyan-cli" })).rejects.toMatchObject({ error: "unauthorized_client" });
  });
  it("serializes competing decisions and competing redemptions", async () => {
    const auth = await service.authorize({ client_id: "quyan-cli" });
    const decisions = await Promise.allSettled([
      service.decide(userId, auth.user_code, true),
      service.decide(userId, auth.user_code, true),
    ]);
    expect(decisions.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await pollReady(auth.device_code);
    const results = await Promise.allSettled([
      service.exchange("quyan-cli", auth.device_code),
      service.exchange("quyan-cli", auth.device_code),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.oAuthDeviceSession.count({ where: { userId } })).toBe(1);
    expect(await prisma.oAuthRefreshToken.count({ where: { userId } })).toBe(1);
  });
  it("rotates tokens, extends idle expiry, preserves website JWT version and revokes on reuse", async () => {
    const { tokens } = await approved();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const renewed = await oauth.exchangeToken(request, {
      grant_type: "refresh_token",
      client_id: "quyan-cli",
      refresh_token: tokens.refresh_token,
    });
    expect(renewed.refresh_token).not.toBe(tokens.refresh_token);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).updateTime).toEqual(user.updateTime);
    await expect(
      oauth.exchangeToken(request, {
        grant_type: "refresh_token",
        client_id: "quyan-cli",
        refresh_token: tokens.refresh_token,
      }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
    await expect(authenticate(renewed.access_token)).rejects.toMatchObject({ statusCode: 401 });
    await expect(
      oauth.exchangeToken(request, {
        grant_type: "refresh_token",
        client_id: "quyan-cli",
        refresh_token: renewed.refresh_token,
      }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
  });
  it("never issues two refresh pairs concurrently and commits compromise revocation", async () => {
    const { tokens } = await approved();
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        oauth.exchangeToken(request, {
          grant_type: "refresh_token",
          client_id: "quyan-cli",
          refresh_token: tokens.refresh_token,
        }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await prisma.oAuthDeviceSession.findFirstOrThrow({ where: { userId } })).revokedAt).not.toBeNull();
    expect(await prisma.oAuthRefreshToken.count({ where: { userId } })).toBe(2);
  });
  it("caps refreshed scopes to account permissions, client scopes and the device snapshot", async () => {
    const { tokens } = await approved();
    vi.mocked(oauthScopeService.listForUser).mockResolvedValue([{ scope: "profile", grantable: true }] as any);
    const renewed = await oauth.exchangeToken(request, {
      grant_type: "refresh_token",
      client_id: "quyan-cli",
      refresh_token: tokens.refresh_token,
    });
    expect(renewed.scope).toBe("profile");
    vi.mocked(oauthScopeService.listForUser).mockResolvedValue([
      { scope: "profile", grantable: true },
      { scope: "relay:token:read", grantable: true },
    ] as any);
    const again = await oauth.exchangeToken(request, {
      grant_type: "refresh_token",
      client_id: "quyan-cli",
      refresh_token: renewed.refresh_token,
    });
    expect(again.scope).toBe("profile");
    await prisma.oAuthClient.update({ where: { id: clientId }, data: { scopes: [] } });
    const narrowed = await oauth.exchangeToken(request, {
      grant_type: "refresh_token",
      client_id: "quyan-cli",
      refresh_token: again.refresh_token,
    });
    expect(narrowed.scope).toBe("");
  });
  it("isolates accounts and clients, paginates sessions and invalidates access immediately on revocation", async () => {
    const { tokens } = await approved();
    const session = await prisma.oAuthDeviceSession.findFirstOrThrow({ where: { userId } });
    const foreign = (await newUser()).id;
    await expect(service.revoke(foreign, session.id)).rejects.toMatchObject({ statusCode: 404 });
    expect((await service.list(foreign, 1, 10)).total).toBe(0);
    expect(await service.list(userId, 1, 1)).toMatchObject({ total: 1, pageSize: 1, items: [{ id: session.id }] });
    expect((await service.list(userId, 2, 1)).items).toHaveLength(0);
    await prisma.oAuthClient.create({
      data: {
        userId: foreign,
        clientId: "fixture-other",
        name: "other",
        clientType: "public",
        reviewStatus: "approved",
        scopes: [],
        grantTypes: ["refresh_token"],
        redirectUris: [],
      },
    });
    await expect(
      oauth.exchangeToken(request, {
        grant_type: "refresh_token",
        client_id: "fixture-other",
        refresh_token: tokens.refresh_token,
      }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
    await service.revoke(userId, session.id);
    await expect(authenticate(tokens.access_token)).rejects.toMatchObject({ statusCode: 401 });
  });
  it("revoke endpoint invalidates the whole device and password changes revoke sessions", async () => {
    const first = await approved();
    await oauth.revokeToken(request, {
      token: first.tokens.refresh_token!,
      client_id: "quyan-cli",
      token_type_hint: "refresh_token",
    });
    await expect(authenticate(first.tokens.access_token)).rejects.toMatchObject({ statusCode: 401 });
    const second = await approved();
    await UserRepository.getInstance().updateById(userId, { password: "fixture-replacement" });
    await expect(authenticate(second.tokens.access_token)).rejects.toMatchObject({ statusCode: 401 });
  });
  it("reports only access expiration as TOKEN_EXPIRED and rejects unavailable accounts and clients", async () => {
    const { tokens } = await approved();
    await prisma.oAuthAccessToken.update({
      where: { tokenHash: hashDeviceCredential(tokens.access_token) },
      data: { expiresAt: new Date(0) },
    });
    await expect(authenticate(tokens.access_token)).rejects.toMatchObject({ code: CustomCode.TOKEN_EXPIRED });
    await prisma.user.update({ where: { id: userId }, data: { status: 0 } });
    await expect(
      oauth.exchangeToken(request, {
        grant_type: "refresh_token",
        client_id: "quyan-cli",
        refresh_token: tokens.refresh_token,
      }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
    await prisma.oAuthClient.update({ where: { id: clientId }, data: { status: 0 } });
    await expect(authenticate(tokens.access_token)).rejects.toMatchObject({ statusCode: 401 });
  });
  it("rejects idle expiration and invalidates unconsumed approvals on password changes", async () => {
    const { tokens } = await approved();
    await prisma.oAuthDeviceSession.updateMany({ where: { userId }, data: { idleExpiresAt: new Date(0) } });
    await expect(authenticate(tokens.access_token)).rejects.toMatchObject({ statusCode: 401 });
    await expect(
      oauth.exchangeToken(request, {
        grant_type: "refresh_token",
        client_id: "quyan-cli",
        refresh_token: tokens.refresh_token,
      }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
    const pending = await service.authorize({ client_id: "quyan-cli" });
    await service.decide(userId, pending.user_code, true);
    await UserRepository.getInstance().updateById(userId, { password: "fixture-replacement" });
    await pollReady(pending.device_code);
    await expect(service.exchange("quyan-cli", pending.device_code)).rejects.toMatchObject({ error: "invalid_grant" });
  });
  it("records activity without extending idle expiry and rejects device grant removal immediately", async () => {
    const { tokens } = await approved();
    const session = await prisma.oAuthDeviceSession.findFirstOrThrow({ where: { userId } });
    await prisma.oAuthDeviceSession.update({ where: { id: session.id }, data: { lastUsedAt: new Date(0) } });
    await authenticate(tokens.access_token);
    const active = await prisma.oAuthDeviceSession.findUniqueOrThrow({ where: { id: session.id } });
    expect(active.lastUsedAt.getTime()).toBeGreaterThan(0);
    expect(active.idleExpiresAt).toEqual(session.idleExpiresAt);
    await prisma.oAuthClient.update({ where: { id: clientId }, data: { grantTypes: ["refresh_token"] } });
    await expect(authenticate(tokens.access_token)).rejects.toMatchObject({ statusCode: 401 });
    await expect(
      oauth.exchangeToken(request, {
        grant_type: "refresh_token",
        client_id: "quyan-cli",
        refresh_token: tokens.refresh_token,
      }),
    ).rejects.toMatchObject({ error: "unauthorized_client" });
  });
});
