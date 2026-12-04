import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { prisma } from "@/config/database";
import { env } from "@/config/env";
import { createApp } from "@/app";
import { Permission } from "@/constant/permission";
import { JWTAccessIns } from "@/util/auth";
import { hashPassword } from "@/util/crypto";
import { withReplayProtection } from "../util/replay-protection-test-helper";

describe("probe account management access", () => {
  const originalMasterKey = env.relay.channelProbe.masterKey;
  let app: Express;
  const base = "/v1/relay-channel-probes/accounts";
  const groups: string[] = [];
  const users: string[] = [];
  let readerToken = "";
  let managerToken = "";
  const suffix = `${Date.now()}${Math.floor(Math.random() * 10_000)}`;
  beforeAll(async () => {
    env.relay.channelProbe.masterKey = "fixture-probe-encryption-key".repeat(4);
    app = createApp();
    for (const [role, permissions] of [
      ["reader", [Permission.RELAY_CHANNEL_PROBE_READ]],
      ["manager", [Permission.RELAY_CHANNEL_PROBE_READ, Permission.RELAY_CHANNEL_PROBE_ACCOUNT_MANAGE]],
    ] as const) {
      const group = await prisma.group.create({
        data: {
          username: `probe_${role}_${suffix}`,
          name: `Probe ${role}`,
          level: 1,
          permissions: JSON.stringify(permissions),
        },
      });
      groups.push(group.id);
      const user = await prisma.user.create({
        data: {
          username: `probe_${role}_${suffix}`,
          password: hashPassword("test-password"),
          groupId: group.id,
          permissionAdds: [],
          permissionRemoves: [],
        },
      });
      users.push(user.id);
      const token = JWTAccessIns.generateToken(
        {
          userId: user.id,
          updatedAt: user.updateTime.toISOString(),
          status: user.status,
        },
        3600,
      );
      if (role === "manager") managerToken = token;
      else readerToken = token;
    }
  });
  afterAll(async () => {
    env.relay.channelProbe.masterKey = originalMasterKey;
    await prisma.relayChannelProbeAccount.deleteMany({ where: { name: `static_${suffix}` } });
    if (users.length) await prisma.user.deleteMany({ where: { id: { in: users } } });
    if (groups.length) await prisma.group.deleteMany({ where: { id: { in: groups } } });
  });
  it("does not allow probe readers to list or bind shared accounts", async () => {
    expect((await request(app).get(base)).status).toBe(401);
    expect((await request(app).get(base).set("Authorization", `Bearer ${readerToken}`)).status).toBe(403);

    const allowed = await request(app).get(base).set("Authorization", `Bearer ${managerToken}`);
    expect(allowed.status).toBe(200);
    expect(JSON.stringify(allowed.body)).not.toContain("encryptedCredentials");
  });

  it("accepts a signed direct-key write and returns only safe editor fields", async () => {
    const body = {
      credentialSource: "static",
      name: `static_${suffix}`,
      staticAccessToken: "fixture-direct-key",
      sessionAllowedOrigins: ["https://panel.example.test"],
    };
    const send = (token: string) =>
      withReplayProtection(request(app).post(base).set("Authorization", `Bearer ${token}`), body, base).send(body);
    await send(readerToken).expect(403);
    const created = await send(managerToken).expect(200);
    expect(created.body.data).toMatchObject({ credentialSource: "static", hasCredentials: true });
    expect(JSON.stringify(created.body)).not.toContain(body.staticAccessToken);
    const url = `${base}/${created.body.data.id}/editor`;
    const editor = await withReplayProtection(
      request(app).post(url).set("Authorization", `Bearer ${managerToken}`),
      {},
      url,
    )
      .send({})
      .expect(200);
    expect(editor.body.data.sessionAllowedOrigins).toEqual(body.sessionAllowedOrigins);
    expect(JSON.stringify(editor.body)).not.toContain(body.staticAccessToken);
  });

  it("does not echo malformed JSON from an account-write request", async () => {
    const response = await request(app)
      .post(base)
      .type("json")
      .send('{"staticAccessToken": fixture-malformed-private}')
      .expect(400);
    expect(response.text).not.toContain("fixture-malformed-private");
  });
});
