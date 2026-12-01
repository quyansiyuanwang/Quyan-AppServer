import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "@/app";
import { prisma } from "@/config/database";
import { JWTAccessIns } from "@/util/auth";
import { SYSTEM_OAUTH_CLIENTS } from "@/constant/system-oauth-clients";
import { DEVICE_LOGIN_POLICY } from "@/services/oauth/device-login-policy";
import { hashDeviceCredential } from "@/services/oauth/oauth-device.service";
import { withReplayProtection } from "../util/replay-protection-test-helper";
import type { Express } from "express";

let app: Express;
let bearer: string;
beforeAll(() => {
  app = createApp();
});
beforeEach(async () => {
  await prisma.oAuthClient.deleteMany({ where: { clientId: SYSTEM_OAUTH_CLIENTS.CLI.clientId } });
  const user = await prisma.user.create({
    data: {
      username: `device-http-${randomUUID()}`,
      password: "fixture-hash",
      permissionAdds: [],
      permissionRemoves: [],
    },
  });
  bearer = JWTAccessIns.generateToken({ userId: user.id, updatedAt: user.updateTime.toISOString(), status: 1 }, 120);
  await prisma.oAuthClient.create({
    data: {
      userId: user.id,
      clientId: SYSTEM_OAUTH_CLIENTS.CLI.clientId,
      name: "Quyan CLI",
      clientType: "public",
      isSystemClient: true,
      reviewStatus: "approved",
      grantTypes: [...SYSTEM_OAUTH_CLIENTS.CLI.grantTypes],
      scopes: ["profile"],
      redirectUris: [],
    },
  });
});
const authorize = () =>
  request(app)
    .post("/v1/oauth/device/authorization")
    .type("form")
    .send({ client_id: SYSTEM_OAUTH_CLIENTS.CLI.clientId, scope: "profile", device_name: "Fixture terminal" });
const exchange = (device_code: string) =>
  request(app)
    .post("/v1/oauth/token")
    .type("form")
    .send({ grant_type: DEVICE_LOGIN_POLICY.grantType, client_id: SYSTEM_OAUTH_CLIENTS.CLI.clientId, device_code });

describe("device login HTTP contract and guards", () => {
  it("accepts protocol forms, requires an explicit signed decision and revokes from the website", async () => {
    const start = await authorize().expect(200);
    expect(start.body).toHaveProperty("device_code");
    expect(start.body).not.toHaveProperty("data");
    expect(start.headers["cache-control"]).toContain("no-store");
    const code = start.body.user_code;
    const preview = await request(app)
      .post("/v1/oauth/device/preview")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ user_code: code })
      .expect(200);
    expect(preview.body.data).toMatchObject({ deviceName: "Fixture terminal", userCode: code });
    expect(await prisma.oAuthDeviceSession.count()).toBe(0);
    const decision = { user_code: code, approve: true };
    await request(app)
      .post("/v1/oauth/device/decision")
      .set("Authorization", `Bearer ${bearer}`)
      .send(decision)
      .expect(400);
    await withReplayProtection(
      request(app).post("/v1/oauth/device/decision").set("Authorization", `Bearer ${bearer}`),
      decision,
      "/v1/oauth/device/decision",
    )
      .send(decision)
      .expect(200);
    await prisma.oAuthDeviceAuthorization.update({
      where: { deviceCodeHash: hashDeviceCredential(start.body.device_code) },
      data: { nextPollAt: new Date(0) },
    });
    const token = await exchange(start.body.device_code).expect(200);
    expect(token.body).toMatchObject({ token_type: "Bearer", expires_in: DEVICE_LOGIN_POLICY.accessLifetimeSeconds });
    expect(token.body).not.toHaveProperty("data");
    const list = await request(app)
      .get("/v1/oauth/device/sessions?page=1&pageSize=1")
      .set("Authorization", `Bearer ${bearer}`)
      .expect(200);
    expect(list.body.data).toMatchObject({ total: 1, page: 1, pageSize: 1 });
    const path = `/v1/oauth/device/sessions/${list.body.data.items[0].id}`;
    await withReplayProtection(
      request(app).delete(path).set("Authorization", `Bearer ${bearer}`),
      undefined,
      path,
    ).expect(200);
    await request(app).get("/v1/users/me").set("Authorization", `Bearer ${token.body.access_token}`).expect(401);
  });
  it("keeps polling errors raw and denies unauthenticated website requests", async () => {
    const start = await authorize().expect(200);
    const poll = await exchange(start.body.device_code).expect(400);
    expect(poll.body.error).toBe("slow_down");
    expect(poll.body).not.toHaveProperty("data");
    await request(app).get("/v1/oauth/device/sessions").expect(401);
    await request(app).post("/v1/oauth/device/preview").send({ user_code: start.body.user_code }).expect(401);
  });
  it("returns raw protocol validation errors for malformed form bodies", async () => {
    for (const path of ["/v1/oauth/device/authorization", "/v1/oauth/token", "/v1/oauth/revoke"]) {
      const response = await request(app).post(path).type("form").send({}).expect(400);
      expect(response.body.error).toBe("invalid_request");
      expect(response.body).not.toHaveProperty("code");
      expect(response.headers["cache-control"]).toContain("no-store");
    }
  });
});
