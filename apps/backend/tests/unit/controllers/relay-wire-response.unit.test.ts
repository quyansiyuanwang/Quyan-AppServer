import { describe, expect, it, vi } from "vitest";
import { RelayProxyController } from "@/api/controllers/_unversioned/relay-proxy.controller";
import { EventEmitter } from "node:events";
describe("relay raw JSON response", () => {
  it("sends unchanged wire bytes and attaches the parsed body for bounded audit", async () => {
    const controller = new RelayProxyController() as any;
    controller.relayTokenService = { validateProxyToken: vi.fn(async () => ({ userId: "u", id: "t" })) };
    const raw = Buffer.from('{ "usage":{"prompt_tokens":1}, "text":"中文" }');
    const parsed = JSON.parse(raw.toString());
    controller.relayProxyService = {
      forwardRequest: vi.fn(async () => ({
        status: 200,
        headers: { "content-type": "application/json", "content-length": raw.length, "x-request-id": "r" },
        data: parsed,
        rawBody: raw,
      })),
    };
    const response = Object.assign(new EventEmitter(), {
      locals: {},
      status: vi.fn(),
      setHeader: vi.fn(),
      end: vi.fn(),
    });
    const request = { headers: { authorization: "Bearer sk-rlt-fixture-relay-token" }, res: response };
    await controller.handleRequest(request);
    expect(response.end).toHaveBeenCalledWith(raw);
    expect((response.locals as any).responseBody).toBe(parsed);
    expect((response.locals as any).preparedAuditBody).toBe(true);
    expect(response.setHeader).not.toHaveBeenCalledWith("content-length", expect.anything());
  });
});

describe("relay model discovery wire formats", () => {
  it("returns Gemini model discovery for beta routes and keeps OpenAI discovery for v1", async () => {
    const controller = new RelayProxyController() as any;
    controller.relayTokenService = { validateProxyToken: vi.fn(async () => ({ id: "token" })) };
    controller.relayProxyService = {
      getAvailableModelsForToken: vi.fn(async (_token: unknown, format: string) =>
        format === "gemini" ? ["gemini-flash"] : ["openai-model"],
      ),
    };
    const request = {
      headers: { authorization: "Bearer sk-rlt-fixture-relay-token" },
      res: { locals: {} },
    };

    const gemini = await controller.modelsVAny("1beta", request);
    expect(controller.relayProxyService.getAvailableModelsForToken).toHaveBeenLastCalledWith(
      { id: "token" },
      "gemini",
    );
    expect(gemini).toEqual({
      models: [
        {
          name: "models/gemini-flash",
          version: "1",
          displayName: "gemini-flash",
          description: "gemini-flash",
          supportedGenerationMethods: ["generateContent", "streamGenerateContent"],
        },
      ],
    });

    const geminiV1 = await controller.modelsVAny("1", {
      ...request,
      query: { key: "sk-rlt-fixture-relay-token" },
    });
    expect(geminiV1).toEqual(gemini);

    const openai = await controller.modelsVAny("1", request);
    expect(controller.relayProxyService.getAvailableModelsForToken).toHaveBeenLastCalledWith(
      { id: "token" },
      "openai-chat-completions",
    );
    expect(openai).toMatchObject({ object: "list", data: [{ id: "openai-model", object: "model" }] });
  });
});
