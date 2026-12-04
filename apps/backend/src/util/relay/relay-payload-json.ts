import { parser } from "stream-json";
import type { RelayPayload } from "@/services/infrastructure/relay-payload-store";
import { RELAY_PAYLOAD_IO } from "@/config/relay-payload-policy";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const METADATA_LIMIT = RELAY_PAYLOAD_IO.metadataBytes;
const lengths = new WeakMap<object, number>();
export function setRelaySerializedLength(value: object, length: number) {
  lengths.set(value, length);
  return value;
}
export function relaySerializedLength(value: unknown): number | undefined {
  return value !== null && typeof value === "object" ? lengths.get(value) : undefined;
}
export interface RelayJsonProjection {
  fields: Record<string, any>;
  serializedLength: number;
  complete: boolean;
  images: { openai: boolean; anthropic: boolean; gemini: boolean; generation: boolean };
}

/** Parse JSON syntax without assembling unselected strings (including base64 image data). */
export async function projectRelayJson(
  payload: RelayPayload,
  keys: readonly string[],
  signal?: AbortSignal,
): Promise<RelayJsonProjection> {
  const input = payload.open(signal);
  const tokens = parser({
    packValues: false,
    packKeys: false,
    streamKeys: true,
    packNumbers: true,
    streamNumbers: false,
  });
  const transfer = pipeline(input, tokens).catch((error) => {
    tokens.destroy(error);
  });
  const fields: Record<string, any> = Object.create(null);
  const selected = new Set(keys);
  const frames: Array<{
    first: boolean;
    keys?: Set<string>;
    summary: Record<string, any>;
    key: string;
    rootField?: string;
  }> = [];
  const images = { openai: false, anthropic: false, gemini: false, generation: false };
  const summaryKeys = new Set([
    "type",
    "image_url",
    "url",
    "file_id",
    "source",
    "inlineData",
    "fileData",
    "mimeType",
    "mime_type",
    "data",
    "fileUri",
    "file_uri",
  ]);
  const summarize = (value: any) => {
    const frame = frames.at(-1);
    if (frame && summaryKeys.has(frame.key)) frame.summary[frame.key] = value;
  };
  let summaryText = "";
  let parsedKey = "";
  let readingKey = false;
  let serializedLength = 0;
  let complete = true;
  let keyBudget = 0;
  let currentKey = "";
  let captureKey: string | undefined;
  let captured = "";
  let captureDepth = 0;
  let pendingSurrogate = "";
  const append = (text: string) => {
    serializedLength += text.length;
    if (captureKey !== undefined) {
      if (captured.length + text.length <= METADATA_LIMIT) captured += text;
      else {
        delete fields[captureKey];
        captureKey = undefined;
        complete = false;
      }
    }
  };
  const valuePrefix = () => {
    const parent = frames.at(-1);
    if (parent && !parent.keys) {
      if (!parent.first) append(",");
      parent.first = false;
    }
    if (frames.length === 1 && frames[0]?.keys && selected.has(currentKey)) {
      captureKey = currentKey;
      captured = "";
      captureDepth = frames.length;
    }
  };
  const valueEnd = () => {
    if (captureKey !== undefined && frames.length === captureDepth) {
      fields[captureKey] = JSON.parse(captured);
      captureKey = undefined;
    }
  };
  try {
    for await (const token of tokens) {
      signal?.throwIfAborted();
      switch (token.name) {
        case "startKey":
          parsedKey = "";
          readingKey = true;
          break;
        case "endKey": {
          readingKey = false;
          const frame = frames.at(-1)!;
          if (!frame.first) append(",");
          frame.first = false;
          const key = parsedKey;
          frame.key = key;
          keyBudget += key.length;
          if (keyBudget <= METADATA_LIMIT) {
            if (frame.keys!.has(key)) complete = false;
            frame.keys!.add(key);
          } else complete = false;
          if (frames.length === 1) currentKey = key;
          append(JSON.stringify(key) + ":");
          break;
        }
        case "startObject":
        case "startArray":
          valuePrefix();
          append(token.name === "startObject" ? "{" : "[");
          frames.push({
            first: true,
            summary: Object.create(null),
            key: "",
            rootField: frames.length === 1 ? currentKey : frames.at(-1)?.rootField,
            ...(token.name === "startObject" ? { keys: new Set<string>() } : {}),
          });
          break;
        case "endObject":
        case "endArray":
          append(token.name === "endObject" ? "}" : "]");
          {
            const frame = frames.pop()!;
            const record = frame.summary;
            const type = String(record.type || "").trim();
            const url = typeof record.image_url === "string" ? record.image_url : record.image_url?.url;
            if ((type === "image_url" && Boolean(url)) || (type === "input_image" && Boolean(url || record.file_id)))
              images.openai = true;
            if (type === "image" && record.source && typeof record.source === "object") images.anthropic = true;
            for (const [name, keys] of [
              ["inlineData", ["data"]],
              ["fileData", ["fileUri", "file_uri"]],
            ] as const) {
              const data = record[name];
              const mime = String(data?.mimeType || data?.mime_type || "").toLowerCase();
              if (
                data &&
                keys.some((key) => typeof data[key] === "string" && data[key]) &&
                (!mime || mime.startsWith("image/"))
              )
                images.gemini = true;
            }
            if (frames.length === 2 && frame.rootField === "tools" && type === "image_generation")
              images.generation = true;
            summarize(record);
          }
          valueEnd();
          break;
        case "startString":
          valuePrefix();
          append('"');
          pendingSurrogate = "";
          summaryText = "";
          break;
        case "stringChunk": {
          if (readingKey) {
            if (parsedKey.length + token.value.length <= METADATA_LIMIT) parsedKey += token.value;
            else {
              parsedKey = "";
              complete = false;
            }
            break;
          }
          let text = pendingSurrogate + token.value;
          if (summaryText.length < 128)
            summaryText += String(token.value)
              .trim()
              .slice(0, 128 - summaryText.length);
          pendingSurrogate = /[\uD800-\uDBFF]$/.test(text) ? text.slice(-1) : "";
          if (pendingSurrogate) text = text.slice(0, -1);
          append(JSON.stringify(text).slice(1, -1));
          break;
        }
        case "endString":
          summarize(summaryText);
          append(JSON.stringify(pendingSurrogate).slice(1, -1));
          append('"');
          valueEnd();
          break;
        case "numberValue":
          valuePrefix();
          append(JSON.stringify(Number(token.value)));
          valueEnd();
          break;
        case "trueValue":
        case "falseValue":
        case "nullValue":
          valuePrefix();
          append(token.name === "trueValue" ? "true" : token.name === "falseValue" ? "false" : "null");
          valueEnd();
          break;
      }
    }
    await transfer;
    return { fields, serializedLength, complete, images };
  } finally {
    input.destroy();
    tokens.destroy();
    await transfer;
  }
}

/** Compatibility path: assemble directly from tokens, without a second whole-body JSON string. */
export async function readRelayJson(payload: RelayPayload, signal?: AbortSignal): Promise<any> {
  const input = payload.open(signal);
  const tokens = parser();
  const transfer = pipeline(input, tokens).catch((error) => {
    tokens.destroy(error);
  });
  let result: any;
  const stack: Array<{ value: any; key?: string }> = [];
  const save = (value: any) => {
    const frame = stack.at(-1);
    if (!frame) result = value;
    else if (Array.isArray(frame.value)) frame.value.push(value);
    else
      Object.defineProperty(frame.value, frame.key!, { value, enumerable: true, configurable: true, writable: true });
  };
  try {
    for await (const token of tokens) {
      switch (token.name) {
        case "startObject":
        case "startArray": {
          const value = token.name === "startObject" ? {} : [];
          save(value);
          stack.push({ value });
          break;
        }
        case "endObject":
        case "endArray":
          stack.pop();
          break;
        case "keyValue":
          stack.at(-1)!.key = token.value;
          break;
        case "stringValue":
          save(token.value);
          break;
        case "numberValue":
          save(Number(token.value));
          break;
        case "nullValue":
          save(null);
          break;
        case "trueValue":
          save(true);
          break;
        case "falseValue":
          save(false);
          break;
      }
    }
    await transfer;
    return result;
  } finally {
    input.destroy();
    tokens.destroy();
    await transfer;
  }
}

/** Bound string escaping as well as output writes; never JSON.stringify the entire document. */
export function* relayJsonChunks(value: any): Generator<Buffer> {
  if (value === null || typeof value !== "object") {
    if (typeof value === "string") {
      yield Buffer.from('"');
      for (let offset = 0; offset < value.length; ) {
        let end = Math.min(value.length, offset + RELAY_PAYLOAD_IO.chunkBytes / 8);
        if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
        yield Buffer.from(JSON.stringify(value.slice(offset, end)).slice(1, -1));
        offset = end;
      }
      yield Buffer.from('"');
    } else yield Buffer.from(JSON.stringify(value) ?? "null");
    return;
  }
  if (Buffer.isBuffer(value)) {
    yield value;
    return;
  }
  const array = Array.isArray(value);
  yield Buffer.from(array ? "[" : "{");
  let first = true;
  for (const key of array ? Array.from({ length: value.length }, (_, index) => String(index)) : Object.keys(value)) {
    if (!array && value[key] === undefined) continue;
    if (!first) yield Buffer.from(",");
    first = false;
    if (!array) {
      yield* relayJsonChunks(key);
      yield Buffer.from(":");
    }
    yield* relayJsonChunks(value[key]);
  }
  yield Buffer.from(array ? "]" : "}");
}

export const relayJsonStream = (value: unknown) => Readable.from(relayJsonChunks(value));
