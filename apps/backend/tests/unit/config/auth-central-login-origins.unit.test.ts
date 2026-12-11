import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "crypto";
import { DEVELOPER_PRODUCTS } from "@quyan/shared";
import { buildAuthConfig } from "@/config/env/auth";
import { buildRuntimeConfig } from "@/config/env/runtime";
import type { EnvSnapshot } from "@/config/env/source";

const { publicKey: passwordEncryptionPublicKey, privateKey: passwordEncryptionPrivateKey } = generateKeyPairSync(
  "rsa",
  {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  },
);

describe("central-login default origins", () => {
  it("allows the local legacy frontend as an exact first-party origin", () => {
    const source = {
      NODE_ENV: "development",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.test",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);
    const config = buildAuthConfig(source, runtime);

    expect(config.centralLogin.allowedOrigins).toContain("https://legacy.qysyw.test:5174");
    expect(runtime.corsAllowedOrigins).toContain("https://ai.console.qysyw.test:5173");
    expect(config.refreshCookie.domain).toBe(".qysyw.test");
    expect(config.sessionCookie.domain).toBe(".qysyw.test");
    expect(config.webAuthn.origins).toEqual(["https://auth.qysyw.test:5173"]);
  });

  it("trusts every shared product console as an exact local origin", () => {
    const source = {
      NODE_ENV: "development",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.test",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);

    for (const product of DEVELOPER_PRODUCTS)
      expect(runtime.corsAllowedOrigins).toContain(`https://${product.urlSlug}.console.qysyw.test:5173`);
  });

  it("derives exact production origins from ROOT_DOMAIN", () => {
    const source = {
      NODE_ENV: "production",
      PORT: "10001",
      ROOT_DOMAIN: "md.qysyw.cn",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      AUTH_CENTER_JWT_PRIVATE_KEY: "test-private-key",
      AUTH_CENTER_JWT_PUBLIC_KEY: "test-public-key",
      PASSWORD_ENCRYPTION_PRIVATE_KEY: passwordEncryptionPrivateKey,
      PASSWORD_ENCRYPTION_PUBLIC_KEY: passwordEncryptionPublicKey,
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);
    const auth = buildAuthConfig(source, runtime);

    expect(runtime.corsAllowedOrigins).toContain("https://ai.console.md.qysyw.cn");
    expect(auth.centralLogin.allowedOrigins).toContain("https://auth.md.qysyw.cn");
    expect(auth.webAuthn).toMatchObject({
      rpId: "md.qysyw.cn",
      origins: ["https://auth.md.qysyw.cn"],
    });
    expect(auth.social.frontendBaseUrl).toBe("https://auth.md.qysyw.cn");
    expect(auth.social.androidAppLinkOrigin).toBe("https://auth.md.qysyw.cn");
    expect(auth.authCenter.issuer).toBe("https://api.md.qysyw.cn/auth-center");
  });

  it("uses an explicit Android App Link origin without deriving it from the frontend", () => {
    const source = {
      NODE_ENV: "development",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.test",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      FRONTEND_BASE_URL: "https://auth.qysyw.test",
      ANDROID_APP_LINK_ORIGIN: "https://android-auth.qysyw.test",
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);
    const auth = buildAuthConfig(source, runtime);

    expect(auth.social.androidAppLinkOrigin).toBe("https://android-auth.qysyw.test");
  });

  it("does not derive an Android App Link origin from a local HTTP frontend", () => {
    const source = {
      NODE_ENV: "development",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.test",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      FRONTEND_BASE_URL: "http://localhost:5173",
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);
    const auth = buildAuthConfig(source, runtime);

    expect(auth.social.androidAppLinkOrigin).toBe("");
  });

  it("rejects a relative frontend URL when deriving the Android App Link origin", () => {
    const source = {
      NODE_ENV: "development",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.test",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      FRONTEND_BASE_URL: "/oauth",
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);

    expect(() => buildAuthConfig(source, runtime)).toThrow("FRONTEND_BASE_URL must be an absolute URL");
  });

  it("expands additional trusted roots into exact origins", () => {
    const source = {
      NODE_ENV: "production",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.cn",
      ADDITIONAL_ROOT_DOMAINS: "md.qysyw.cn",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      AUTH_CENTER_JWT_PRIVATE_KEY: "test-private-key",
      AUTH_CENTER_JWT_PUBLIC_KEY: "test-public-key",
      PASSWORD_ENCRYPTION_PRIVATE_KEY: passwordEncryptionPrivateKey,
      PASSWORD_ENCRYPTION_PUBLIC_KEY: passwordEncryptionPublicKey,
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);
    const auth = buildAuthConfig(source, runtime);

    expect(runtime.trustedRootDomains).toEqual(["qysyw.cn", "md.qysyw.cn"]);
    expect(runtime.corsAllowedOrigins).toContain("https://terminal.md.qysyw.cn");
    expect(auth.centralLogin.allowedOrigins).toContain("https://auth.md.qysyw.cn");
    expect(auth.webAuthn.origins).toEqual(["https://auth.qysyw.cn", "https://auth.md.qysyw.cn"]);
    expect(auth.centralLogin.allowedOrigins).not.toContain("https://*.md.qysyw.cn");
  });

  it("rejects reused Auth Center JWT keys for password encryption", () => {
    const source = {
      NODE_ENV: "production",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.cn",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      AUTH_CENTER_JWT_PRIVATE_KEY: passwordEncryptionPrivateKey,
      AUTH_CENTER_JWT_PUBLIC_KEY: passwordEncryptionPublicKey,
      PASSWORD_ENCRYPTION_PRIVATE_KEY: passwordEncryptionPrivateKey,
      PASSWORD_ENCRYPTION_PUBLIC_KEY: passwordEncryptionPublicKey,
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);

    expect(() => buildAuthConfig(source, runtime)).toThrow("must not reuse AUTH_CENTER_JWT keys");
  });

  it("rejects mismatched password encryption key pairs", () => {
    const { publicKey: otherPublicKey } = generateKeyPairSync("rsa", {
      modulusLength: 3072,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const source = {
      NODE_ENV: "production",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.cn",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      AUTH_CENTER_JWT_PRIVATE_KEY: passwordEncryptionPrivateKey,
      AUTH_CENTER_JWT_PUBLIC_KEY: passwordEncryptionPublicKey,
      PASSWORD_ENCRYPTION_PRIVATE_KEY: passwordEncryptionPrivateKey,
      PASSWORD_ENCRYPTION_PUBLIC_KEY: otherPublicKey,
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);

    expect(() => buildAuthConfig(source, runtime)).toThrow("does not match PASSWORD_ENCRYPTION_PRIVATE_KEY");
  });

  it("rejects WebAuthn origins outside the configured auth site family", () => {
    const source = {
      NODE_ENV: "production",
      PORT: "10001",
      ROOT_DOMAIN: "qysyw.cn",
      JWT_ACCESS_SECRET: "test-access-secret",
      JWT_REFRESH_SECRET: "test-refresh-secret",
      AUTH_CENTER_JWT_PRIVATE_KEY: "test-private-key",
      AUTH_CENTER_JWT_PUBLIC_KEY: "test-public-key",
      WEBAUTHN_ALLOWED_ORIGINS: "https://www.qysyw.cn",
    } as EnvSnapshot;
    const runtime = buildRuntimeConfig(source);

    expect(() => buildAuthConfig(source, runtime)).toThrow(
      "WEBAUTHN_ALLOWED_ORIGINS may only include exact auth origins",
    );
  });
});
