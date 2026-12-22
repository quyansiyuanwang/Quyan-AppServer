import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "crypto";
import { normalizeCookieSameSite, sanitizeInt } from "./common";
import { buildFirstPartyOrigins } from "./domain";
import type { EnvSnapshot } from "./source";

let generatedKeyPair: { privateKey: string; publicKey: string } | null = null;
let generatedPasswordEncryptionKeyPair: { privateKey: string; publicKey: string } | null = null;

function normalizePem(value: string | undefined): string | undefined {
  const normalized = String(value || "").trim();
  return normalized ? normalized.replace(/\\n/g, "\n") : undefined;
}

function getGeneratedKeyPair(isProduction: boolean, isTest: boolean): { privateKey: string; publicKey: string } {
  if (!generatedKeyPair) {
    generatedKeyPair = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    if (!isTest && !isProduction)
      console.warn(
        "[AuthCenter] AUTH_CENTER_JWT_PRIVATE_KEY/AUTH_CENTER_JWT_PUBLIC_KEY not set, using ephemeral dev key pair",
      );
  }
  return generatedKeyPair;
}

function getGeneratedPasswordEncryptionKeyPair(
  isProduction: boolean,
  isTest: boolean,
): { privateKey: string; publicKey: string } {
  if (!generatedPasswordEncryptionKeyPair) {
    generatedPasswordEncryptionKeyPair = generateKeyPairSync("rsa", {
      modulusLength: 3072,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    if (!isTest && !isProduction)
      console.warn(
        "[AuthCenter] PASSWORD_ENCRYPTION_PRIVATE_KEY/PASSWORD_ENCRYPTION_PUBLIC_KEY not set, using ephemeral dev key pair",
      );
  }
  return generatedPasswordEncryptionKeyPair;
}

function exportPublicKey(key: KeyObject): string {
  return key.export({ type: "spki", format: "pem" }).toString();
}

function hasSamePublicKey(left: KeyObject, rightPem: string | undefined): boolean {
  if (!rightPem) return false;
  try {
    return left
      .export({ type: "spki", format: "der" })
      .equals(createPublicKey(rightPem).export({ type: "spki", format: "der" }));
  } catch {
    return false;
  }
}

function assertPasswordEncryptionKeysAreIndependent(
  publicKey: KeyObject,
  source: EnvSnapshot,
  configuredPublicKey: string,
  configuredPrivateKey: string,
): void {
  const authCenterPublicKey = normalizePem(source.AUTH_CENTER_JWT_PUBLIC_KEY);
  const authCenterPrivateKey = normalizePem(source.AUTH_CENTER_JWT_PRIVATE_KEY);
  if (
    configuredPublicKey === authCenterPublicKey ||
    configuredPrivateKey === authCenterPrivateKey ||
    hasSamePublicKey(publicKey, authCenterPublicKey) ||
    hasSamePublicKey(publicKey, authCenterPrivateKey)
  ) {
    throw new Error(
      "PASSWORD_ENCRYPTION_PRIVATE_KEY/PASSWORD_ENCRYPTION_PUBLIC_KEY must not reuse AUTH_CENTER_JWT keys",
    );
  }
}

function normalizeConfiguredPasswordEncryptionKeys(
  source: EnvSnapshot,
  publicKeyPem: string,
  privateKeyPem: string,
): { publicKey: string; privateKey: string } {
  if (!publicKeyPem.includes("-----BEGIN PUBLIC KEY-----") || !publicKeyPem.includes("-----END PUBLIC KEY-----"))
    throw new Error("PASSWORD_ENCRYPTION_PUBLIC_KEY must be an SPKI public key in PEM format");
  if (!privateKeyPem.includes("-----BEGIN PRIVATE KEY-----") || !privateKeyPem.includes("-----END PRIVATE KEY-----"))
    throw new Error("PASSWORD_ENCRYPTION_PRIVATE_KEY must be a PKCS8 private key in PEM format");

  let publicKey: KeyObject;
  let privateKey: KeyObject;
  try {
    publicKey = createPublicKey(publicKeyPem);
    privateKey = createPrivateKey(privateKeyPem);
  } catch {
    throw new Error("PASSWORD_ENCRYPTION_PRIVATE_KEY/PASSWORD_ENCRYPTION_PUBLIC_KEY must be valid PEM RSA keys");
  }

  if (
    publicKey.asymmetricKeyType !== "rsa" ||
    privateKey.asymmetricKeyType !== "rsa" ||
    (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072 ||
    (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072
  ) {
    throw new Error(
      "PASSWORD_ENCRYPTION_PRIVATE_KEY/PASSWORD_ENCRYPTION_PUBLIC_KEY must be RSA keys with at least 3072 bits",
    );
  }

  const derivedPublicKey = createPublicKey(privateKey);
  if (
    !publicKey.export({ type: "spki", format: "der" }).equals(derivedPublicKey.export({ type: "spki", format: "der" }))
  )
    throw new Error("PASSWORD_ENCRYPTION_PUBLIC_KEY does not match PASSWORD_ENCRYPTION_PRIVATE_KEY");

  assertPasswordEncryptionKeysAreIndependent(publicKey, source, publicKeyPem, privateKeyPem);
  return {
    publicKey: exportPublicKey(publicKey),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function buildPasswordEncryptionConfig(source: EnvSnapshot, runtime: { isProduction: boolean; isTest: boolean }) {
  const configuredPublicKey = normalizePem(source.PASSWORD_ENCRYPTION_PUBLIC_KEY);
  const configuredPrivateKey = normalizePem(source.PASSWORD_ENCRYPTION_PRIVATE_KEY);
  if (!!configuredPublicKey !== !!configuredPrivateKey)
    throw new Error("PASSWORD_ENCRYPTION_PRIVATE_KEY and PASSWORD_ENCRYPTION_PUBLIC_KEY must be configured together");
  if (runtime.isProduction && !configuredPublicKey)
    throw new Error("PASSWORD_ENCRYPTION_PUBLIC_KEY is not defined in production environment");
  if (runtime.isProduction && !configuredPrivateKey)
    throw new Error("PASSWORD_ENCRYPTION_PRIVATE_KEY is not defined in production environment");

  const configured =
    configuredPublicKey && configuredPrivateKey
      ? normalizeConfiguredPasswordEncryptionKeys(source, configuredPublicKey, configuredPrivateKey)
      : undefined;
  const generated = configured
    ? undefined
    : getGeneratedPasswordEncryptionKeyPair(runtime.isProduction, runtime.isTest);
  const publicKey = configured?.publicKey ?? generated!.publicKey;

  return {
    algorithm: "RSA-OAEP-256" as const,
    privateKey: configured?.privateKey ?? generated!.privateKey,
    publicKey,
    keyId:
      String(source.PASSWORD_ENCRYPTION_KEY_ID || "").trim() ||
      createHash("sha256").update(publicKey).digest("hex").slice(0, 32),
  };
}

function buildAuthCenterConfig(
  source: EnvSnapshot,
  runtime: { isProduction: boolean; isTest: boolean; port: number; rootDomain: string },
) {
  const publicKey = normalizePem(source.AUTH_CENTER_JWT_PUBLIC_KEY);
  const privateKey = normalizePem(source.AUTH_CENTER_JWT_PRIVATE_KEY);
  if (runtime.isProduction && !publicKey)
    throw new Error("AUTH_CENTER_JWT_PUBLIC_KEY is not defined in production environment");
  if (runtime.isProduction && !privateKey)
    throw new Error("AUTH_CENTER_JWT_PRIVATE_KEY is not defined in production environment");
  const generated = publicKey && privateKey ? undefined : getGeneratedKeyPair(runtime.isProduction, runtime.isTest);
  const resolvedPublicKey = publicKey || generated!.publicKey;

  return {
    issuer: String(
      source.AUTH_CENTER_ISSUER ||
        (runtime.isProduction
          ? `https://api.${runtime.rootDomain}/auth-center`
          : `http://localhost:${runtime.port}/auth-center`),
    ).trim(),
    algorithm: "RS256" as const,
    privateKey: privateKey || generated!.privateKey,
    publicKey: resolvedPublicKey,
    keyId: String(
      source.AUTH_CENTER_JWT_KID || createHash("sha256").update(resolvedPublicKey).digest("hex").slice(0, 16),
    ).trim(),
    jwksPath: "/auth-center/.well-known/jwks.json",
    discoveryPath: "/auth-center/.well-known/openid-configuration",
  };
}

function resolveAndroidAppLinkOrigin(source: EnvSnapshot, frontendBaseUrl: string): string {
  const configured = String(source.ANDROID_APP_LINK_ORIGIN || "").trim();
  if (configured) return configured;
  if (!frontendBaseUrl) return "";
  let frontendUrl: URL;
  try {
    frontendUrl = new URL(frontendBaseUrl);
  } catch {
    throw new Error("FRONTEND_BASE_URL must be an absolute URL");
  }
  return frontendUrl.protocol === "https:" ? frontendUrl.origin : "";
}

function buildSocialConfig(source: EnvSnapshot, runtime: { isProduction: boolean; rootDomain: string }) {
  const frontendBaseUrl = String(
    source.FRONTEND_BASE_URL || (runtime.isProduction ? `https://auth.${runtime.rootDomain}` : ""),
  ).trim();
  return {
    frontendBaseUrl,
    androidAppLinkOrigin: resolveAndroidAppLinkOrigin(source, frontendBaseUrl),
    github: {
      enabled: source.GITHUB_OAUTH_ENABLED === "true",
      clientId: String(source.GITHUB_OAUTH_CLIENT_ID || "").trim(),
      clientSecret: String(source.GITHUB_OAUTH_CLIENT_SECRET || "").trim(),
      authorizeUrl: String(source.GITHUB_OAUTH_AUTHORIZE_URL || "https://github.com/login/oauth/authorize").trim(),
      tokenUrl: String(source.GITHUB_OAUTH_TOKEN_URL || "https://github.com/login/oauth/access_token").trim(),
      userUrl: String(source.GITHUB_OAUTH_USER_URL || "https://api.github.com/user").trim(),
      emailUrl: String(source.GITHUB_OAUTH_EMAIL_URL || "https://api.github.com/user/emails").trim(),
      scope: String(source.GITHUB_OAUTH_SCOPE || "read:user user:email").trim(),
      callbackPath: String(source.GITHUB_OAUTH_CALLBACK_PATH || "/v1/auth/external/github/callback").trim(),
    },
    wechatOpen: {
      enabled: source.WECHAT_OPEN_OAUTH_ENABLED === "true",
      appId: String(source.WECHAT_OPEN_APP_ID || "").trim(),
      appSecret: String(source.WECHAT_OPEN_APP_SECRET || "").trim(),
      authorizeUrl: String(source.WECHAT_OPEN_AUTHORIZE_URL || "https://open.weixin.qq.com/connect/qrconnect").trim(),
      tokenUrl: String(source.WECHAT_OPEN_TOKEN_URL || "https://api.weixin.qq.com/sns/oauth2/access_token").trim(),
      userUrl: String(source.WECHAT_OPEN_USER_URL || "https://api.weixin.qq.com/sns/userinfo").trim(),
      scope: String(source.WECHAT_OPEN_SCOPE || "snsapi_login").trim(),
      callbackPath: String(source.WECHAT_OPEN_CALLBACK_PATH || "/v1/auth/external/wechat-open/callback").trim(),
    },
    wechatWeb: {
      enabled: source.WECHAT_WEB_OAUTH_ENABLED === "true",
      appId: String(source.WECHAT_WEB_APP_ID || "").trim(),
      appSecret: String(source.WECHAT_WEB_APP_SECRET || "").trim(),
      authorizeUrl: String(
        source.WECHAT_WEB_OAUTH_AUTHORIZE_URL || "https://open.weixin.qq.com/connect/oauth2/authorize",
      ).trim(),
      tokenUrl: String(source.WECHAT_WEB_TOKEN_URL || "https://api.weixin.qq.com/sns/oauth2/access_token").trim(),
      userUrl: String(source.WECHAT_WEB_USER_URL || "https://api.weixin.qq.com/sns/userinfo").trim(),
      scope: String(source.WECHAT_WEB_SCOPE || "snsapi_userinfo").trim(),
      callbackPath: String(source.WECHAT_WEB_CALLBACK_PATH || "/v1/auth/external/wechat-web/callback").trim(),
    },
    stateTtlSeconds: sanitizeInt(source.EXTERNAL_AUTH_STATE_TTL_SECONDS, 600, 60, 3600),
    qrLoginTtlSeconds: sanitizeInt(source.QR_LOGIN_TTL_SECONDS, 300, 60, 1800),
    qrLoginPollIntervalSeconds: sanitizeInt(source.QR_LOGIN_POLL_INTERVAL_SECONDS, 2, 1, 30),
  };
}

function parseCentralLoginAllowedOrigins(
  source: EnvSnapshot,
  runtime: { isProduction: boolean; rootDomain: string; trustedRootDomains?: readonly string[] },
): string[] {
  const configuredOrigins = String(source.CENTRAL_LOGIN_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (configuredOrigins.length > 0) return configuredOrigins;
  return (runtime.trustedRootDomains ?? [runtime.rootDomain]).flatMap((domain) =>
    buildFirstPartyOrigins(domain, runtime.isProduction ? undefined : ":5173"),
  );
}

function normalizeWebAuthnOrigin(value: string): string {
  let origin: URL;
  try {
    origin = new URL(value.trim());
  } catch {
    throw new Error("WEBAUTHN_ALLOWED_ORIGINS must contain valid HTTPS origins");
  }

  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("WEBAUTHN_ALLOWED_ORIGINS must contain exact HTTPS origins without paths, queries, or fragments");

  return origin.origin;
}

function resolveWebAuthnOrigins(
  source: EnvSnapshot,
  runtime: { isProduction: boolean; rootDomain: string; trustedRootDomains?: readonly string[] },
): string[] {
  const expectedOrigins = (runtime.trustedRootDomains ?? [runtime.rootDomain]).flatMap((domain) =>
    buildFirstPartyOrigins(domain, runtime.isProduction ? undefined : ":5173").filter(
      (origin) => new URL(origin).hostname === `auth.${domain}`,
    ),
  );
  const configuredValue = String(source.WEBAUTHN_ALLOWED_ORIGINS || source.WEBAUTHN_ORIGIN || "").trim();
  if (!configuredValue) return expectedOrigins;

  const allowedOrigins = [...new Set(configuredValue.split(",").map(normalizeWebAuthnOrigin))];
  const expectedOriginSet = new Set(expectedOrigins);
  if (allowedOrigins.some((origin) => !expectedOriginSet.has(origin)))
    throw new Error(
      "WEBAUTHN_ALLOWED_ORIGINS may only include exact auth origins for ROOT_DOMAIN or ADDITIONAL_ROOT_DOMAINS",
    );

  return allowedOrigins;
}

function resolveCookieDomain(value: string | undefined, defaultCookieDomain: string | undefined) {
  if (value === undefined) return defaultCookieDomain;
  return String(value).trim() || undefined;
}

export function buildAuthConfig(
  source: EnvSnapshot,
  runtime: { isProduction: boolean; isTest: boolean; port: number; rootDomain: string },
) {
  const accessTokenSecret = source.JWT_ACCESS_SECRET;
  const refreshTokenSecret = source.JWT_REFRESH_SECRET;
  if (!accessTokenSecret) throw new Error("JWT_ACCESS_SECRET is not defined in environment variables");
  if (!refreshTokenSecret) throw new Error("JWT_REFRESH_SECRET is not defined in environment variables");
  const trustedDeviceSameSite = normalizeCookieSameSite(source.TWO_FACTOR_TRUSTED_DEVICE_COOKIE_SAMESITE, "strict");
  const refreshSameSite = normalizeCookieSameSite(source.AUTH_REFRESH_COOKIE_SAMESITE, "strict");
  const sessionSameSite = normalizeCookieSameSite(source.AUTH_SESSION_COOKIE_SAMESITE, "strict");
  // The central login flow returns users to sibling first-party applications.
  // Scope session cookies to the configured service family unless an operator
  // explicitly narrows them to a host.
  const defaultCookieDomain = !runtime.isTest ? `.${runtime.rootDomain}` : undefined;
  const twoFactor = {
    trustWindowMinutes: sanitizeInt(source.TWO_FACTOR_TRUST_WINDOW_MINUTES, 1440, 0, 525600),
    totpIntervalSeconds: sanitizeInt(source.TWO_FACTOR_TOTP_INTERVAL_SECONDS, 30, 15, 300),
    totpWindowSteps: sanitizeInt(source.TWO_FACTOR_TOTP_WINDOW_STEPS, 1, 0, 10),
    recoveryCodeCount: sanitizeInt(source.TWO_FACTOR_RECOVERY_CODE_COUNT, 10, 1, 50),
    reminderEnabled: source.TWO_FACTOR_REMINDER_ENABLED !== "false",
    reminderIntervalDays: sanitizeInt(source.TWO_FACTOR_REMINDER_INTERVAL_DAYS, 7, 1, 365),
  };
  return {
    accessTokenSecret,
    refreshTokenSecret,
    accessTokenExpiresIn: source.JWT_ACCESS_EXPIRES_IN || "5",
    refreshTokenExpiresIn: source.JWT_REFRESH_EXPIRES_IN || "60",
    trustedDeviceSecret: String(source.TWO_FACTOR_TRUSTED_DEVICE_SECRET || "").trim(),
    twoFactor,
    twoFactorTrustWindowMinutes: twoFactor.trustWindowMinutes,
    trustedDeviceCookie: {
      sameSite: trustedDeviceSameSite,
      domain: resolveCookieDomain(source.TWO_FACTOR_TRUSTED_DEVICE_COOKIE_DOMAIN, defaultCookieDomain),
    },
    refreshCookie: {
      name: String(source.AUTH_REFRESH_COOKIE_NAME || "").trim() || "refresh_token",
      sameSite: refreshSameSite,
      domain: resolveCookieDomain(source.AUTH_REFRESH_COOKIE_DOMAIN, defaultCookieDomain),
    },
    sessionCookie: {
      name: String(source.AUTH_SESSION_COOKIE_NAME || "").trim() || "auth_session_id",
      sameSite: sessionSameSite,
      domain: resolveCookieDomain(source.AUTH_SESSION_COOKIE_DOMAIN, defaultCookieDomain),
      forceOfflineTtlDays: sanitizeInt(source.AUTH_SESSION_FORCE_OFFLINE_TTL_DAYS, 30, 1, 3650),
    },
    webAuthn: {
      rpName: source.WEBAUTHN_RP_NAME || "AppServer",
      rpId: source.WEBAUTHN_RP_ID || (runtime.isProduction ? runtime.rootDomain : "localhost"),
      origins: resolveWebAuthnOrigins(source, runtime),
    },
    centralLogin: {
      allowedOrigins: parseCentralLoginAllowedOrigins(source, runtime),
      flowTtlSeconds: sanitizeInt(source.CENTRAL_LOGIN_FLOW_TTL_SECONDS, 600, 60, 1800),
    },
    recaptcha: {
      enabled: source.RECAPTCHA_ENABLED === "true",
      secretKey: source.RECAPTCHA_SECRET_KEY || "",
      minScore: Number.parseFloat(source.RECAPTCHA_MIN_SCORE || "0.5"),
    },
    turnstile: { siteKey: source.TURNSTILE_SITE_KEY || "", secretKey: source.TURNSTILE_SECRET_KEY || "" },
    social: buildSocialConfig(source, runtime),
    authCenter: buildAuthCenterConfig(source, runtime),
    passwordEncryption: buildPasswordEncryptionConfig(source, runtime),
  };
}
