import type { RelayPayload } from "@/services/infrastructure/relay-payload-store";
import { BadRequestError } from "@/util/errors";
import { RELAY_PAYLOAD_IO } from "@/config/relay-payload-policy";

export interface RelayBytePatch {
  start: number;
  end: number;
  value: Buffer;
}

/** Apply sorted, nonoverlapping byte edits without decoding the surrounding image/tool content. */
export async function* patchRelayPayload(payload: RelayPayload, patches: RelayBytePatch[], signal?: AbortSignal) {
  let position = 0;
  let index = 0;
  for await (const raw of payload.open(signal)) {
    const chunk = raw as Buffer;
    const end = position + chunk.length;
    let cursor = position;
    while (index < patches.length && patches[index].start < end) {
      const patch = patches[index];
      const start = Math.max(position, patch.start);
      if (cursor < start) yield chunk.subarray(cursor - position, start - position);
      if (patch.start >= position) yield patch.value;
      cursor = Math.max(cursor, Math.min(end, patch.end));
      if (patch.end <= end) index++;
      else break;
    }
    if (cursor < end) yield chunk.subarray(cursor - position);
    position = end;
  }
}

/** Input has already passed JSON syntax validation. Only root keys are retained. */
export async function jsonRootPatches(payload: RelayPayload, changes: Record<string, unknown>, signal?: AbortSignal) {
  const patches: RelayBytePatch[] = [];
  const remaining = new Set(Object.keys(changes));
  let depth = 0,
    position = 0,
    valueStart = -1,
    valueEnd = -1,
    close = -1;
  let quoted = false,
    escaped = false,
    readingKey = false,
    expectingKey = false,
    expectingValue = false;
  let keyText = "",
    key = "",
    rootHasFields = false;
  const finish = () => {
    if (valueStart >= 0 && remaining.has(key)) {
      patches.push({ start: valueStart, end: valueEnd, value: Buffer.from(JSON.stringify(changes[key])) });
      remaining.delete(key);
    }
    valueStart = -1;
  };
  for await (const raw of payload.open(signal)) {
    for (const byte of raw as Buffer) {
      if (quoted) {
        if (readingKey) {
          keyText += String.fromCharCode(byte);
          if (keyText.length > RELAY_PAYLOAD_IO.metadataBytes)
            throw new BadRequestError("JSON root key too large", undefined, {
              messageKey: "relayProxy.invalidJsonBody",
            });
        }
        if (escaped) escaped = false;
        else if (byte === 92) escaped = true;
        else if (byte === 34) {
          quoted = false;
          if (readingKey) {
            key = JSON.parse('"' + keyText);
            readingKey = false;
            expectingKey = false;
          }
        }
        if (valueStart >= 0) valueEnd = position + 1;
      } else if (byte === 34) {
        quoted = true;
        if (depth === 1 && expectingKey) {
          readingKey = true;
          keyText = "";
          rootHasFields = true;
        } else if (depth === 1 && expectingValue) {
          valueStart = position;
          expectingValue = false;
        }
        if (valueStart >= 0) valueEnd = position + 1;
      } else if (byte === 123 || byte === 91) {
        if (depth === 1 && expectingValue) {
          valueStart = position;
          expectingValue = false;
        }
        depth++;
        if (depth === 1) expectingKey = true;
        if (valueStart >= 0) valueEnd = position + 1;
      } else if (byte === 125 || byte === 93) {
        if (depth === 1) {
          finish();
          close = position;
        } else if (valueStart >= 0) valueEnd = position + 1;
        depth--;
      } else if (depth === 1 && byte === 58) expectingValue = true;
      else if (depth === 1 && byte === 44) {
        finish();
        expectingKey = true;
      } else if (![9, 10, 13, 32].includes(byte)) {
        if (depth === 1 && expectingValue) {
          valueStart = position;
          expectingValue = false;
        }
        if (valueStart >= 0) valueEnd = position + 1;
      }
      position++;
    }
  }
  if (close < 0)
    throw new BadRequestError("Expected a JSON object", undefined, { messageKey: "relayProxy.invalidJsonBody" });
  if (remaining.size)
    patches.push({
      start: close,
      end: close,
      value: Buffer.from(
        (rootHasFields ? "," : "") +
          [...remaining].map((k) => JSON.stringify(k) + ":" + JSON.stringify(changes[k])).join(","),
      ),
    });
  return patches.sort((a, b) => a.start - b.start);
}

export interface RelayMultipartPart {
  name: string;
  headerStart: number;
  header: string;
  start: number;
  end: number;
  text?: string;
}
const multipartError = () =>
  new BadRequestError("Invalid relay multipart body", undefined, {
    messageKey: "relayProxy.multipartModelRewriteFailed",
  });

/** Scan part boundaries with a bounded carry; image bytes never become strings. */
export async function scanRelayMultipart(
  payload: RelayPayload,
  contentType: string,
  signal?: AbortSignal,
): Promise<RelayMultipartPart[]> {
  const boundary = /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const value = boundary?.[1] ?? boundary?.[2];
  if (!value || value.length > 200 || /[\r\n]/.test(value)) throw multipartError();
  const marker = Buffer.from("\r\n--" + value);
  let buffer: Buffer = Buffer.alloc(0),
    offset = 0;
  let state: "first" | "header" | "body" | "done" = "first";
  let current: RelayMultipartPart | undefined;
  const parts: RelayMultipartPart[] = [];
  let headerBytes = 0;
  const advance = (bytes: number) => {
    buffer = buffer.subarray(bytes);
    offset += bytes;
  };
  for await (const raw of payload.open(signal)) {
    buffer = Buffer.concat([buffer, raw as Buffer]);
    while (state !== "done") {
      if (state === "first") {
        const first = Buffer.from("--" + value + "\r\n");
        if (buffer.length < first.length) break;
        if (!buffer.subarray(0, first.length).equals(first)) throw multipartError();
        advance(first.length);
        state = "header";
      } else if (state === "header") {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) {
          if (headerBytes + buffer.length > RELAY_PAYLOAD_IO.metadataBytes) throw multipartError();
          break;
        }
        headerBytes += end;
        if (headerBytes > RELAY_PAYLOAD_IO.metadataBytes || parts.length >= RELAY_PAYLOAD_IO.maxMultipartParts)
          throw multipartError();
        const header = buffer.subarray(0, end).toString("latin1");
        const disposition = /(?:^|\r\n)content-disposition\s*:\s*form-data[^\r\n]*/i.exec(header)?.[0];
        const match = disposition?.match(/\bname\s*=\s*(?:"([^"]*)"|([^;\s]*))/i);
        current = {
          name: match?.[1] ?? match?.[2] ?? "",
          headerStart: offset,
          header,
          start: offset + end + 4,
          end: 0,
        };
        if (current.name === "model" && /\bfilename\s*=/i.test(disposition ?? "")) throw multipartError();
        advance(end + 4);
        state = "body";
      } else {
        let end = buffer.indexOf(marker);
        while (
          end >= 0 &&
          buffer.length >= end + marker.length + 2 &&
          !["\r\n", "--"].includes(buffer.subarray(end + marker.length, end + marker.length + 2).toString("ascii"))
        )
          end = buffer.indexOf(marker, end + 1);
        const complete = end >= 0 && buffer.length >= end + marker.length + 2;
        const consume = complete ? end : Math.max(0, buffer.length - marker.length - 2);
        if (current!.name === "model") {
          if ((current!.text?.length ?? 0) + consume > RELAY_PAYLOAD_IO.metadataBytes) throw multipartError();
          current!.text = (current!.text ?? "") + buffer.subarray(0, consume).toString("latin1");
        }
        advance(consume);
        if (!complete) break;
        current!.end = offset;
        if (current!.name === "model") current!.text = Buffer.from(current!.text ?? "", "latin1").toString("utf8");
        parts.push(current!);
        const closing = buffer.subarray(marker.length, marker.length + 2).toString("ascii") === "--";
        advance(marker.length + 2);
        state = closing ? "done" : "header";
      }
    }
    if (state === "done") buffer = Buffer.alloc(0);
  }
  if (state !== "done" || parts.filter((p) => p.name === "model").length !== 1) throw multipartError();
  return parts;
}

export function multipartRelayPatches(parts: RelayMultipartPart[], model: string, normalizeImages: boolean) {
  if (/[\r\n]/.test(model)) throw multipartError();
  const patches: RelayBytePatch[] = [];
  const images = parts.filter((p) => p.name === "image" || p.name === "image[]").length;
  for (const part of parts) {
    if (part.name === "model" && part.text !== model)
      patches.push({ start: part.start, end: part.end, value: Buffer.from(model) });
    if (normalizeImages && images >= 2 && part.name === "image") {
      const header = part.header.replace(/(\bname\s*=\s*)("image"|image(?=;|\s|$))/i, '$1"image[]"');
      patches.push({
        start: part.headerStart,
        end: part.headerStart + Buffer.byteLength(part.header, "latin1"),
        value: Buffer.from(header, "latin1"),
      });
    }
  }
  return patches.sort((a, b) => a.start - b.start);
}
