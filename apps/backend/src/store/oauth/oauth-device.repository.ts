import { Prisma, type OAuthDeviceAuthorization } from "@prisma/client";
import { prisma } from "@/config/database";
import type { OAuthTokenPairCreateInput } from "./oauth-authorization.store";
import { DEVICE_LOGIN_POLICY } from "@/services/oauth/device-login-policy";
import { isOfficialDeviceClient } from "@/constant/system-oauth-clients";

/** Conditional writes serialize decisions, redemption, rotation and revocation. */
export class OAuthDeviceRepository {
  private static instance: OAuthDeviceRepository;
  static getInstance() {
    return (this.instance ??= new OAuthDeviceRepository());
  }
  create(data: Prisma.OAuthDeviceAuthorizationUncheckedCreateInput) {
    return prisma.oAuthDeviceAuthorization.create({ data });
  }
  findByUserCode(userCodeHash: string) {
    return prisma.oAuthDeviceAuthorization.findUnique({ where: { userCodeHash }, include: { oauthClient: true } });
  }
  findByDeviceCode(deviceCodeHash: string) {
    return prisma.oAuthDeviceAuthorization.findUnique({ where: { deviceCodeHash }, include: { oauthClient: true } });
  }
  async decide(record: OAuthDeviceAuthorization, userId: string, approve: boolean) {
    return prisma.$transaction(async (tx) => {
      const scopes = Array.isArray(record.scopes)
        ? record.scopes.filter((scope): scope is string => typeof scope === "string")
        : [];
      if (
        !(await this.lockAuthority(tx, { oauthClientId: record.oauthClientId, userId, scopes: approve ? scopes : [] }))
      )
        return false;
      const result = await tx.oAuthDeviceAuthorization.updateMany({
        where: { id: record.id, decision: "pending", status: 1, expiresAt: { gt: new Date() } },
        data: { userId, decision: approve ? "approved" : "denied", decidedAt: new Date() },
      });
      return result.count === 1;
    });
  }
  async poll(record: OAuthDeviceAuthorization, now: Date): Promise<"ready" | "slow_down" | "conflict"> {
    // Compare the persisted poll timestamp so simultaneous pollers cannot both proceed.
    const slow = record.nextPollAt > now;
    const interval = record.intervalSeconds + (slow ? DEVICE_LOGIN_POLICY.slowdownSeconds : 0);
    const result = await prisma.oAuthDeviceAuthorization.updateMany({
      where: {
        id: record.id,
        nextPollAt: record.nextPollAt,
        intervalSeconds: record.intervalSeconds,
        consumedAt: null,
      },
      data: { nextPollAt: new Date(now.getTime() + interval * 1000), intervalSeconds: interval },
    });
    return result.count !== 1 ? "conflict" : slow ? "slow_down" : "ready";
  }
  async redeem(record: OAuthDeviceAuthorization, pair: OAuthTokenPairCreateInput) {
    return prisma.$transaction(async (tx) => {
      // Lock the account before claiming the code, also serializing password changes.
      if (!(await this.lockAuthority(tx, pair))) return false;
      const result = await tx.oAuthDeviceAuthorization.updateMany({
        where: { id: record.id, decision: "approved", consumedAt: null, status: 1, expiresAt: { gt: new Date() } },
        data: { consumedAt: new Date() },
      });
      if (result.count !== 1) return false;
      const session = await tx.oAuthDeviceSession.create({
        data: {
          oauthClientId: pair.oauthClientId,
          userId: pair.userId,
          deviceName: record.deviceName,
          scopes: pair.scopes,
          idleExpiresAt: pair.refreshTokenExpiresAt,
        },
      });
      await this.insertPair(tx, pair, session.id);
      return true;
    });
  }
  findRefresh(tokenHash: string) {
    return prisma.oAuthRefreshToken.findUnique({ where: { tokenHash }, include: { deviceSession: true } });
  }
  findUser(userId: string) {
    return prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
  }
  async rotate(refreshTokenId: string, sessionId: string, pair: OAuthTokenPairCreateInput) {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      if (!(await this.lockAuthority(tx, pair))) return false;
      const session = await tx.oAuthDeviceSession.updateMany({
        where: { id: sessionId, userId: pair.userId, revokedAt: null, status: 1, idleExpiresAt: { gt: now } },
        data: { lastUsedAt: now, idleExpiresAt: pair.refreshTokenExpiresAt, scopes: pair.scopes },
      });
      if (session.count !== 1) return false;
      const result = await tx.oAuthRefreshToken.updateMany({
        where: { id: refreshTokenId, deviceSessionId: sessionId, revokedAt: null, status: 1, expiresAt: { gt: now } },
        data: { revokedAt: now, lastUsedAt: now },
      });
      if (result.count !== 1) {
        // Commit this revocation even when rejecting refresh token reuse.
        await tx.oAuthDeviceSession.update({ where: { id: sessionId }, data: { revokedAt: now } });
        return false;
      }
      await this.insertPair(tx, pair, sessionId);
      return true;
    });
  }
  private async insertPair(tx: Prisma.TransactionClient, pair: OAuthTokenPairCreateInput, deviceSessionId: string) {
    await tx.oAuthAccessToken.create({
      data: {
        oauthClientId: pair.oauthClientId,
        userId: pair.userId,
        deviceSessionId,
        tokenHash: pair.accessTokenHash,
        tokenJti: pair.accessTokenJti,
        scopes: pair.scopes,
        expiresAt: pair.accessTokenExpiresAt,
      },
    });
    await tx.oAuthRefreshToken.create({
      data: {
        oauthClientId: pair.oauthClientId,
        userId: pair.userId,
        deviceSessionId,
        tokenHash: pair.refreshTokenHash,
        expiresAt: pair.refreshTokenExpiresAt,
      },
    });
  }
  private async lockAuthority(
    tx: Prisma.TransactionClient,
    pair: Pick<OAuthTokenPairCreateInput, "userId" | "oauthClientId" | "scopes">,
  ) {
    // A row lock must not change User.updateTime: that would invalidate the website JWT.
    const users = await tx.$queryRaw<Array<{ status: number }>>(
      Prisma.sql`SELECT status FROM users WHERE id = ${pair.userId} FOR UPDATE`,
    );
    if (users[0]?.status !== 1) return false;
    await tx.$queryRaw(Prisma.sql`SELECT id FROM oauth_clients WHERE id = ${pair.oauthClientId} FOR UPDATE`);
    const client = await tx.oAuthClient.findUnique({ where: { id: pair.oauthClientId } });
    return Boolean(
      client &&
        isOfficialDeviceClient(client) &&
        Array.isArray(client.scopes) &&
        pair.scopes.every((scope) => (client.scopes as unknown[]).includes(scope)),
    );
  }
  async revoke(id: string, userId: string) {
    const result = await prisma.oAuthDeviceSession.updateMany({
      where: { id, userId },
      data: { revokedAt: new Date(), status: 0 },
    });
    return result.count === 1;
  }
  async list(userId: string, page: number, pageSize: number) {
    const where = { userId };
    const [items, total] = await prisma.$transaction([
      prisma.oAuthDeviceSession.findMany({
        where,
        include: { oauthClient: { select: { name: true } } },
        orderBy: [{ createTime: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.oAuthDeviceSession.count({ where }),
    ]);
    return { items, total };
  }
}
