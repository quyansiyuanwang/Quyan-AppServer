import type { OAuthClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { SYSTEM_OAUTH_CLIENTS } from "@/constant/system-oauth-clients";
import { clientDrift } from "@/services/users/oauth-client-bootstrap.service";

const CLI = SYSTEM_OAUTH_CLIENTS.CLI;

const stored = (overrides: Partial<OAuthClient> = {}) =>
  ({
    clientId: CLI.clientId,
    clientType: "public",
    isSystemClient: true,
    reviewStatus: "approved",
    grantTypes: [...CLI.grantTypes],
    scopes: [...CLI.scopes],
    ...overrides,
  }) as OAuthClient;

describe("system OAuth client drift", () => {
  it("accepts a client that matches the code definition", () => {
    expect(clientDrift(stored(), CLI)).toEqual([]);
  });

  it("reports a missing device-code grant so device login is not silently disabled", () => {
    expect(clientDrift(stored({ grantTypes: ["authorization_code", "refresh_token"] }), CLI)).toEqual(["grantTypes"]);
  });

  it("reports every mismatched field", () => {
    expect(
      clientDrift(
        stored({ clientType: "confidential", isSystemClient: false, reviewStatus: "pending", scopes: [] }),
        CLI,
      ),
    ).toEqual(["clientType", "isSystemClient", "reviewStatus", "scopes"]);
  });

  it("treats non-array JSON columns as empty", () => {
    expect(clientDrift(stored({ grantTypes: null, scopes: null }), CLI)).toEqual(["grantTypes", "scopes"]);
  });
});
