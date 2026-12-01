import { RELAY_RESPONSE_USAGE_LIMITS } from "@/constant/relay-proxy";

export interface RelayResponseUsage {
  usage?: Record<string, unknown>;
  usageMetadata?: Record<string, unknown>;
}

/** Read top-level usage without decoding or copying potentially large image strings. */
export function extractRelayResponseUsage(body: Buffer): RelayResponseUsage {
  const whitespace = (byte: number) => byte === 32 || byte === 9 || byte === 10 || byte === 13;
  const skipWhitespace = (start: number) => {
    while (start < body.length && whitespace(body[start]!)) start++;
    return start;
  };
  const stringEnd = (start: number): number => {
    let end = start;
    while ((end = body.indexOf(34, end + 1)) >= 0) {
      let backslashes = 0;
      for (let index = end - 1; index > start && body[index] === 92; index--) backslashes++;
      if (backslashes % 2 === 0) return end + 1;
    }
    return -1;
  };
  const valueEnd = (start: number): number => {
    if (body[start] === 34) return stringEnd(start);
    if (body[start] !== 123 && body[start] !== 91) {
      let end = start;
      while (end < body.length && !whitespace(body[end]!) && body[end] !== 44 && body[end] !== 125) end++;
      return end > start ? end : -1;
    }
    const closers: number[] = [];
    for (let index = start; index < body.length; index++) {
      const byte = body[index];
      if (byte === 34) {
        const end = stringEnd(index);
        if (end < 0) return -1;
        index = end - 1;
      } else if (byte === 123 || byte === 91) {
        closers.push(byte === 123 ? 125 : 93);
        if (closers.length > RELAY_RESPONSE_USAGE_LIMITS.nestingDepth) return -1;
      } else if (byte === 125 || byte === 93) {
        if (closers.pop() !== byte) return -1;
        if (!closers.length) return index + 1;
      }
    }
    return -1;
  };

  const result: RelayResponseUsage = {};
  let offset = skipWhitespace(0);
  if (body[offset++] !== 123) return result;
  offset = skipWhitespace(offset);
  if (body[offset] === 125) return result;
  while (offset < body.length) {
    if (body[offset] !== 34) return {};
    const keyEnd = stringEnd(offset);
    if (keyEnd < 0) return {};
    let key: unknown;
    try {
      if (keyEnd - offset <= RELAY_RESPONSE_USAGE_LIMITS.metadataBytes)
        key = JSON.parse(body.toString("utf8", offset, keyEnd));
    } catch {
      return {};
    }
    offset = skipWhitespace(keyEnd);
    if (body[offset++] !== 58) return {};
    offset = skipWhitespace(offset);
    const end = valueEnd(offset);
    if (end < 0) return {};
    if (key === "usage" || key === "usageMetadata") {
      // Duplicate JSON properties use the last value, including invalid/oversized usage.
      delete result[key];
      if (end - offset <= RELAY_RESPONSE_USAGE_LIMITS.metadataBytes) {
        try {
          const value: unknown = JSON.parse(body.toString("utf8", offset, end));
          if (value && typeof value === "object" && !Array.isArray(value))
            result[key] = value as Record<string, unknown>;
        } catch {
          return {};
        }
      }
    }
    offset = skipWhitespace(end);
    if (body[offset] === 125) return skipWhitespace(offset + 1) === body.length ? result : {};
    if (body[offset++] !== 44) return {};
    offset = skipWhitespace(offset);
  }
  return {};
}
