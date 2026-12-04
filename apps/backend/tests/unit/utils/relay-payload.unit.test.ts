import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir, hostname } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { RelayPayloadStore } from "@/services/infrastructure/relay-payload-store";
import { RELAY_PAYLOAD_DEFAULTS, buildRelayPayloadDeployment } from "@/config/relay-payload-policy";
import { projectRelayJson, readRelayJson, relayJsonStream } from "@/util/relay/relay-payload-json";
import {
  jsonRootPatches,
  multipartRelayPatches,
  patchRelayPayload,
  scanRelayMultipart,
} from "@/util/relay/relay-payload-patches";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  vi.restoreAllMocks();
});
async function fixture(overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "relay-payload-test-"));
  const store = new RelayPayloadStore(root, () => ({
    ...RELAY_PAYLOAD_DEFAULTS,
    minFreeDiskBytes: 0,
    memoryThresholdBytes: 32,
    ...overrides,
  }));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  cleanup.push(() => store.close());
  const capture = async (text: string | Buffer, chunks = 7) => {
    const data = Buffer.from(text);
    const payload = await store.capture(
      (async function* () {
        for (let i = 0; i < data.length; i += chunks) yield data.subarray(i, i + chunks);
      })(),
      16 * 1024 * 1024,
    );
    cleanup.push(() => payload.release());
    return payload;
  };
  return { store, root, capture };
}
const contents = async (stream: AsyncIterable<Buffer | string>) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

describe("relay payload storage", () => {
  it("requires an explicit deployment directory and keeps memory mode as default", () => {
    expect(buildRelayPayloadDeployment({}).mode).toBe("memory");
    expect(() => buildRelayPayloadDeployment({ RELAY_PAYLOAD_STORAGE_MODE: "hybrid" })).toThrow("DIRECTORY");
  });
  it("spills and replays identical bytes, keeping readers alive after owner release", async () => {
    const { store, capture } = await fixture();
    const payload = await capture(Buffer.alloc(200000, 42), 8192);
    expect(payload.onDisk).toBe(true);
    const reader = payload.open();
    await payload.release();
    expect(store.snapshot().files).toBe(1);
    expect((await contents(reader)).equals(Buffer.alloc(200000, 42))).toBe(true);
    await vi.waitFor(() => expect(store.snapshot().diskBytes).toBe(0));
  });
  it("shares the memory budget across concurrent payloads without serializing requests", async () => {
    const { store, capture } = await fixture({ memoryThresholdBytes: 64, memoryBudgetBytes: 64 });
    const payloads = await Promise.all(Array.from({ length: 12 }, () => capture("x".repeat(32))));
    expect(store.snapshot().memoryBytes).toBeLessThanOrEqual(64);
    expect(payloads.filter((p) => p.onDisk).length).toBeGreaterThan(0);
    for (const payload of payloads) expect((await payload.readBuffer(32)).length).toBe(32);
  });
  it("cleans partial files on size errors and denies disk and file exhaustion", async () => {
    const { store, capture } = await fixture({ diskBudgetBytes: 64, maxFiles: 1 });
    await expect(store.capture(Readable.from([Buffer.alloc(60), Buffer.alloc(6)]), 64)).rejects.toMatchObject({
      statusCode: 413,
    });
    expect(store.snapshot()).toMatchObject({ memoryBytes: 0, diskBytes: 0, files: 0 });
    await expect(capture(Buffer.alloc(65))).rejects.toMatchObject({ statusCode: 503 });
    const first = await capture(Buffer.alloc(40));
    await expect(capture(Buffer.alloc(40))).rejects.toMatchObject({ statusCode: 503 });
    await first.release();
    expect(store.snapshot().files).toBe(0);
  });
  it("fails closed when the free-disk reserve cannot be met", async () => {
    const { store, capture } = await fixture({ minFreeDiskBytes: Number.MAX_SAFE_INTEGER });
    await expect(capture(Buffer.alloc(100))).rejects.toMatchObject({ statusCode: 503 });
    expect(store.snapshot()).toMatchObject({ memoryBytes: 0, diskBytes: 0, files: 0 });
  });
  it("aborts stalled streams promptly and releases their partial files", async () => {
    const { store } = await fixture();
    const source = new Readable({ read() {} });
    const controller = new AbortController();
    const captured = store.capture(source, 1024, controller.signal);
    source.push(Buffer.alloc(100));
    await vi.waitFor(() => expect(store.snapshot().diskBytes).toBe(100));
    controller.abort();
    await expect(captured).rejects.toMatchObject({ name: "AbortError" });
    expect(store.snapshot()).toMatchObject({ files: 0, diskBytes: 0 });
  });
  it("sweeps only confirmed dead owners and leaves active/unknown directories untouched", async () => {
    const { store, root } = await fixture();
    for (const [pid, host] of [
      [2147483647, hostname()],
      [process.pid, hostname()],
      [2147483646, "unknown-host"],
    ] as const) {
      const dir = path.join(root, `${pid}-${randomUUID()}`);
      await mkdir(dir);
      await writeFile(path.join(dir, "owner.json"), JSON.stringify({ pid, host }));
      await writeFile(path.join(dir, `${randomUUID()}.body`), "private-payload");
    }
    await store.start();
    expect((await readdir(root)).length).toBe(3); // own + live + foreign
  });
});

describe("relay JSON and byte-preserving rewrites", () => {
  it("extracts usage without retaining large base64 and matches canonical fallback length", async () => {
    const { capture } = await fixture();
    const data = {
      data: [{ b64_json: "x".repeat(400000) }],
      text: "\ud800😀\n",
      usage: { prompt_tokens: 345, prompt_tokens_details: { cached_tokens: 123 } },
    };
    const payload = await capture(JSON.stringify(data), 8192);
    const projection = await projectRelayJson(payload, ["usage"]);
    expect(projection.complete).toBe(true);
    expect(projection.fields).toEqual({ usage: data.usage });
    expect(projection.serializedLength).toBe(JSON.stringify(data).length);
    expect(await readRelayJson(payload)).toEqual(data);
  });
  it("detects duplicates for compatibility fallback and safely assembles __proto__", async () => {
    const { capture } = await fixture();
    const payload = await capture('{"model":"a","model":"b","__proto__":{"polluted":true}}');
    expect((await projectRelayJson(payload, ["model"])).complete).toBe(false);
    const parsed = await readRelayJson(payload);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.hasOwn(parsed, "__proto__")).toBe(true);
    expect(parsed).toEqual(JSON.parse('{"model":"b","__proto__":{"polluted":true}}'));
  });
  it("rejects malformed or truncated JSON before forwarding", async () => {
    const { capture } = await fixture();
    for (const text of ['{"a":', '{"a":"oops}', '{"a":1} garbage'])
      await expect(projectRelayJson(await capture(text), [])).rejects.toThrow();
  });
  it.each([
    [
      {
        messages: [
          { content: [{ type: "image_url", image_url: { url: "data:image/png;base64," + "x".repeat(300000) } }] },
        ],
      },
      "openai",
    ],
    [{ messages: [{ content: [{ type: "image", source: { data: "x".repeat(300000) } }] }] }, "anthropic"],
    [{ contents: [{ parts: [{ inlineData: { mimeType: "image/png", data: "x".repeat(300000) } }] }] }, "gemini"],
    [{ tools: [{ type: "image_generation" }] }, "generation"],
  ])("retains the existing image concurrency classification without assembling images", async (body, protocol) => {
    const { capture } = await fixture();
    const projection = await projectRelayJson(await capture(JSON.stringify(body), 8192), ["model"]);
    expect(projection.complete).toBe(true);
    expect(projection.images[protocol as keyof typeof projection.images]).toBe(true);
  });
  it("patches only root values and preserves surrounding raw bytes including whitespace", async () => {
    const { capture } = await fixture();
    const raw = '{ "messages" : [{"text":"a😀","model":"nested"}], "model" : "old", "stream": true }';
    const payload = await capture(raw);
    const patches = await jsonRootPatches(payload, { model: "new", stream_options: { include_usage: true } });
    const updated = (await contents(patchRelayPayload(payload, patches))).toString();
    expect(updated).toBe(raw.replace('"old"', '"new"').replace(/ }$/, ' ,"stream_options":{"include_usage":true}}'));
    expect(JSON.parse(updated).messages).toEqual(JSON.parse(raw).messages);
  });
  it("streams serialization with Unicode, escapes, sparse arrays and nulls", async () => {
    const array = [1, null, undefined] as unknown[];
    delete array[1];
    array[2] = null;
    const value = { x: "😀\n\ud800".repeat(10000), array, nested: { a: false, b: undefined } };
    expect((await contents(relayJsonStream(value))).toString()).toBe(JSON.stringify(value));
  });
  it("scans and rewrites multipart model and image names without altering binary parts", async () => {
    const { capture } = await fixture();
    const image = Buffer.from([0, 255, 13, 10, 42, 128, 34]);
    const raw = Buffer.concat([
      Buffer.from(
        '--b\r\nContent-Disposition: form-data; name="model"\r\n\r\nold\r\n--b\r\nContent-Disposition: form-data; name="image"; filename="a"\r\n\r\n',
      ),
      image,
      Buffer.from('\r\n--b\r\nContent-Disposition: form-data; name="image"; filename="b"\r\n\r\n'),
      image,
      Buffer.from("\r\n--b--\r\n"),
    ]);
    const payload = await capture(raw, 1);
    const parts = await scanRelayMultipart(payload, "multipart/form-data; boundary=b");
    expect(parts.map((p) => p.name)).toEqual(["model", "image", "image"]);
    const result = await contents(patchRelayPayload(payload, multipartRelayPatches(parts, "mapped", true)));
    expect(
      result.equals(
        Buffer.from(
          raw.toString("latin1").replace("old", "mapped").replaceAll('name="image"', 'name="image[]"'),
          "latin1",
        ),
      ),
    ).toBe(true);
  });
});
