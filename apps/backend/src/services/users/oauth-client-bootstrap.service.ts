import type { OAuthClient, PrismaClient } from "@prisma/client";
import { getLogger, LogCategory } from "@/util/logger";
import { SYSTEM_OAUTH_CLIENTS, androidAppLinkRedirectUri } from "@/constant/system-oauth-clients";
import { ConfigService } from "@/services/system/config.service";

const logger = getLogger("OAuthClientBootstrap", LogCategory.APPLICATION);

type SystemClientDefinition = (typeof SYSTEM_OAUTH_CLIENTS)[keyof typeof SYSTEM_OAUTH_CLIENTS];

/**
 * Stored rows are only repaired by `pnpm run db:seed:system-clients`, so drift must
 * be reported loudly: a stale `grantTypes` array silently disables device login
 * even though the client still looks healthy.
 */
export function clientDrift(client: OAuthClient, expected: SystemClientDefinition): string[] {
  const drift: string[] = [];
  if (client.clientType !== "public") drift.push("clientType");
  if (!client.isSystemClient) drift.push("isSystemClient");
  if (client.reviewStatus !== "approved") drift.push("reviewStatus");
  const granted = Array.isArray(client.grantTypes) ? (client.grantTypes as unknown[]) : [];
  if (!expected.grantTypes.every((grant) => granted.includes(grant))) drift.push("grantTypes");
  const scopes = Array.isArray(client.scopes) ? (client.scopes as unknown[]) : [];
  if (!expected.scopes.every((scope) => scopes.includes(scope))) drift.push("scopes");
  return drift;
}

/**
 * 系统 OAuth 客户端启动验证服务
 * 用于在应用启动时验证系统客户端的存在性和完整性
 */
export class OAuthClientBootstrapService {
  private static instance: OAuthClientBootstrapService | null = null;

  private constructor(private readonly prisma: PrismaClient) {}

  static getInstance(prisma: PrismaClient): OAuthClientBootstrapService {
    if (!this.instance) {
      this.instance = new OAuthClientBootstrapService(prisma);
    }
    return this.instance;
  }

  /**
   * 验证系统级 OAuth 客户端
   * 不创建，仅验证和记录警告
   */
  async verifySystemClients(): Promise<void> {
    const socialConfig = await ConfigService.getInstance().getSocialAuthConfig();
    for (const [entry, expected] of Object.entries(SYSTEM_OAUTH_CLIENTS)) {
      const { clientId } = expected;
      const client = await this.prisma.oAuthClient.findUnique({
        where: { clientId },
      });

      if (!client) {
        logger.error(`系统 OAuth 客户端缺失: ${clientId}. 请运行 'pnpm run db:seed:system-clients' 修复。`);
        continue;
      }
      if (entry === "ANDROID" && socialConfig.androidAppLinkOrigin) {
        const redirectUri = androidAppLinkRedirectUri(socialConfig.androidAppLinkOrigin);
        await this.prisma.oAuthClient.update({
          where: { clientId },
          data: { redirectUris: [redirectUri] },
        });
      } else if (entry === "ANDROID") {
        logger.warn(`Android App Link is not configured for ${clientId}; device-code login remains available`);
      }
      const drift = clientDrift(client, expected);
      if (drift.length > 0) {
        logger.error(
          `系统 OAuth 客户端 ${clientId} 与代码定义不一致: ${drift.join(", ")}. 请运行 'pnpm run db:seed:system-clients' 修复。`,
        );
      } else {
        logger.info(`系统 OAuth 客户端 ${clientId} 验证通过`);
      }
    }
  }
}
