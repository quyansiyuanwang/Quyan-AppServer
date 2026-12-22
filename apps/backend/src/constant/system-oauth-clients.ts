import { DEVICE_LOGIN_POLICY } from "../services/oauth/device-login-policy";
/**
 * 系统级 OAuth 客户端配置
 * 这些客户端由系统自动创建和管理
 */
export const SYSTEM_OAUTH_CLIENTS = {
  CLI: {
    clientId: "quyan-cli",
    name: "Quyan CLI",
    description: "Official Quyan command-line interface",
    grantTypes: ["authorization_code", "refresh_token", DEVICE_LOGIN_POLICY.grantType],
    redirectUris: ["http://127.0.0.1:40016/callback"],
    scopes: [
      "profile",
      "relay:token:read",
      "relay:token:create",
      "relay:token:update",
      "relay:token:delete",
      "relay:channel:read",
      "relay:usage:read",
      "balance:read",
    ],
  },
  ANDROID: {
    clientId: "quyan-android",
    name: "Quyan Android",
    description: "Official Quyan Android application",
    grantTypes: ["authorization_code", "refresh_token", DEVICE_LOGIN_POLICY.grantType],
    scopes: [
      "profile",
      "relay:token:read",
      "relay:token:create",
      "relay:token:update",
      "relay:token:delete",
      "relay:channel:read",
      "relay:usage:read",
      "balance:read",
    ],
  },
  // 未来可扩展
  // DESKTOP: {
  //   clientId: "quyan-desktop",
  //   name: "Quyan Desktop",
  //   description: "Official Quyan desktop application",
  // },
} as const;

export type SystemOAuthClientId = (typeof SYSTEM_OAUTH_CLIENTS)[keyof typeof SYSTEM_OAUTH_CLIENTS]["clientId"];

export function androidAppLinkRedirectUri(origin: string): string {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash)
    throw new Error("ANDROID_APP_LINK_ORIGIN must be an HTTPS origin without credentials, query, or fragment");
  if (base.pathname !== "/" && base.pathname !== "") throw new Error("ANDROID_APP_LINK_ORIGIN must not contain a path");
  return new URL("/oauth/android/callback", base.origin).toString();
}

/** The same eligibility boundary applies at issue, renewal and request authentication. */
export function isOfficialDeviceClient(client: {
  clientId: string;
  status: number;
  reviewStatus: string;
  clientType: string;
  isSystemClient: boolean;
  grantTypes: unknown;
}): boolean {
  return (
    client.status === 1 &&
    client.reviewStatus === "approved" &&
    client.clientType === "public" &&
    client.isSystemClient &&
    Object.values(SYSTEM_OAUTH_CLIENTS).some((entry) => entry.clientId === client.clientId) &&
    Array.isArray(client.grantTypes) &&
    client.grantTypes.includes(DEVICE_LOGIN_POLICY.grantType)
  );
}
