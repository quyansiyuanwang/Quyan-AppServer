import { env } from "@/config/env";
import { RELAY_PAYLOAD_DEFAULTS } from "@/config/relay-payload-policy";
import { getAIResourceConfig } from "./ai-resource-config.service";
import { RelayPayload, RelayPayloadStore } from "./relay-payload-store";
import { AsyncLocalStorage } from "node:async_hooks";

export const relayPayloadContext = new AsyncLocalStorage<Set<RelayPayload>>();
const owners = new WeakMap<RelayPayload, Set<RelayPayload>>();
const closedScopes = new WeakSet<Set<RelayPayload>>();
const released = new WeakSet<RelayPayload>();
let store: RelayPayloadStore | undefined;
export const relayPayloadStorageEnabled = () => env.relayPayloadStorage?.mode === "hybrid";
export function getRelayPayloadStore() {
  return (store ??= new RelayPayloadStore(
    env.relayPayloadStorage.directory,
    () => getAIResourceConfig().relay.payloadStorage ?? RELAY_PAYLOAD_DEFAULTS,
  ));
}
export function ownRelayPayload(payload: RelayPayload): RelayPayload {
  if (released.has(payload)) throw new DOMException("Relay payload already released", "AbortError");
  const scope = relayPayloadContext.getStore();
  if (scope) {
    if (closedScopes.has(scope)) {
      throw new DOMException("Request aborted", "AbortError");
    }
    scope.add(payload);
    owners.set(payload, scope);
  }
  return payload;
}
export async function releaseRelayPayload(payload?: RelayPayload) {
  if (!payload) return;
  if (released.has(payload)) return;
  released.add(payload);
  owners.get(payload)?.delete(payload);
  owners.delete(payload);
  await payload.release();
}
export async function closeRelayPayloadScope(scope: Set<RelayPayload>) {
  if (closedScopes.has(scope)) return;
  closedScopes.add(scope);
  await Promise.all([...scope].map(releaseRelayPayload));
}
export async function captureRelayPayload(
  source: AsyncIterable<Buffer | string>,
  limit: number,
  signal?: AbortSignal,
  onChunk?: (chunk: Buffer) => void,
) {
  const payload = await getRelayPayloadStore().capture(source, limit, signal, onChunk);
  try {
    return ownRelayPayload(payload);
  } catch (error) {
    await payload.release();
    throw error;
  }
}
export async function closeRelayPayloadStore() {
  await store?.close();
  store = undefined;
}
