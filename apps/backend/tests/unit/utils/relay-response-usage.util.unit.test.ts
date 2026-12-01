import { describe, expect, it, vi } from "vitest";
import { RELAY_RESPONSE_USAGE_LIMITS } from "@/constant/relay-proxy";
import { extractRelayResponseUsage } from "@/util/relay/relay-response-usage.util";

describe("extractRelayResponseUsage", () => {
  it("extracts only top-level statistics around large image values without decoding them", () => {
    const usage = { input_tokens: 120, output_tokens: 25, input_tokens_details: { cached_tokens: 96 } };
    const usageMetadata = { promptTokenCount: 120, candidatesTokenCount: 25, cachedContentTokenCount: 96 };
    const body = Buffer.from(
      JSON.stringify({
        data: [{ b64_json: "a".repeat(2 * 1024 * 1024), usage: { prompt_tokens: 9999 } }],
        usage,
        text: 'escaped "usage": {"prompt_tokens":9999}, brackets } ] and a trailing backslash \\',
        usageMetadata,
      }),
    );
    const decode = vi.spyOn(body, "toString");

    expect(extractRelayResponseUsage(body)).toEqual({ usage, usageMetadata });
    expect(decode.mock.calls.length).toBeGreaterThan(0);
    for (const [, start, end] of decode.mock.calls) {
      expect(typeof start).toBe("number");
      expect(typeof end).toBe("number");
      expect(Number(end) - Number(start)).toBeLessThanOrEqual(RELAY_RESPONSE_USAGE_LIMITS.metadataBytes);
    }
    decode.mockRestore();
  });

  it("supports escaped JSON keys, CRLF, and metadata before the image", () => {
    const body = Buffer.from(' \r\n {"us\\u0061ge":{"prompt_tokens":12},"image":"a\\\\", "other":null} \t');
    expect(extractRelayResponseUsage(body)).toEqual({ usage: { prompt_tokens: 12 } });
  });

  it.each([
    "",
    "not JSON",
    "[]",
    '{"data":[{"usage":{"prompt_tokens":9999}}]}',
    '{"usage":null}',
    '{"usage":[]}',
    '{"usage":"text"}',
    '{"usage":{"prompt_tokens":12}',
    '{"usage":{"prompt_tokens":12},"data":[1,2}',
    '{"usage":{"prompt_tokens":12},}',
    '{"usage":{"prompt_tokens":12}} trailing bytes',
    '{"data":"unterminated image',
  ])("returns no usage for absent or incomplete metadata: %s", (text) => {
    expect(extractRelayResponseUsage(Buffer.from(text))).toEqual({});
  });

  it("honors the last duplicate usage field", () => {
    expect(extractRelayResponseUsage(Buffer.from('{"usage":{"prompt_tokens":1},"usage":{"prompt_tokens":2}}'))).toEqual(
      { usage: { prompt_tokens: 2 } },
    );
    expect(extractRelayResponseUsage(Buffer.from('{"usage":{"prompt_tokens":1},"usage":null}'))).toEqual({});
  });

  it("bounds metadata decoding while continuing to other usage fields", () => {
    const body = Buffer.from(
      JSON.stringify({
        usage: { padding: "x".repeat(RELAY_RESPONSE_USAGE_LIMITS.metadataBytes) },
        usageMetadata: { promptTokenCount: 100 },
      }),
    );
    expect(extractRelayResponseUsage(body)).toEqual({ usageMetadata: { promptTokenCount: 100 } });
  });

  it("bounds nesting without recursing through image structures", () => {
    const depth = RELAY_RESPONSE_USAGE_LIMITS.nestingDepth + 1;
    const body = Buffer.from(`{"data":${"[".repeat(depth)}0${"]".repeat(depth)},"usage":{"prompt_tokens":1}}`);
    expect(extractRelayResponseUsage(body)).toEqual({});
  });
});
