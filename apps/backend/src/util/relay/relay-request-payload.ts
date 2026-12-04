import type { RelayPayload } from "@/services/infrastructure/relay-payload-store";
import { readRelayJson, type RelayJsonProjection } from "./relay-payload-json";
import type { RelayMultipartPart } from "./relay-payload-patches";
/** Request-local immutable wire bytes. Parsed objects remain mutable only within isolated branches. */
const payloads = new WeakMap<object, Buffer>();
const storedPayloads = new WeakMap<
  object,
  {
    payload: RelayPayload;
    projection?: RelayJsonProjection;
    multipart?: RelayMultipartPart[];
    auditBody?: unknown;
    signal?: AbortSignal;
    materialized: boolean;
  }
>();
export function setRelayStoredRequest(request: object, payload: RelayPayload, projection?: RelayJsonProjection) {
  storedPayloads.set(request, { payload, projection, materialized: false });
}
export function relayStoredRequest(request: object) {
  return storedPayloads.get(request);
}
export function relayPayloadRequestSignal(request: object, outer?: AbortSignal) {
  const inner = storedPayloads.get(request)?.signal;
  return inner && outer ? AbortSignal.any([inner, outer]) : (inner ?? outer);
}
export function dematerializeRelayRequest(request: any) {
  const stored = storedPayloads.get(request);
  if (!stored) return;
  request.body = stored.projection?.fields ?? { model: stored.multipart?.find((part) => part.name === "model")?.text };
  stored.materialized = false;
}
export async function materializeRelayRequest(request: any) {
  const stored = storedPayloads.get(request);
  if (!stored || stored.materialized) return;
  request.body = stored.projection
    ? await readRelayJson(stored.payload, stored.signal)
    : await stored.payload.readBuffer(stored.payload.size, stored.signal);
  stored.materialized = true;
}
export function relayRawRequestBody(request: object): Buffer | undefined {
  return payloads.get(request);
}
export function parseRelayRequestBody(request: any): void {
  if (!Buffer.isBuffer(request.body) || !/json/i.test(String(request.headers?.["content-type"] ?? ""))) return;
  const raw = request.body;
  request.body = JSON.parse(raw.toString("utf8"));
  payloads.set(request, raw);
}
