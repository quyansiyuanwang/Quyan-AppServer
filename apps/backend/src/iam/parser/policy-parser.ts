import { createHash } from "node:crypto";
import { inspectPolicyJson } from "../diagnostics/source-json";
import type { NormalizedIamPolicyDocument } from "@quyan/shared";
import { IAM_POLICY_LIMITS, iamPolicyDocumentSchema } from "./policy-schema";
import { normalizeIamPolicy } from "./policy-normalizer";
import { IAM_POLICY_CACHE_POLICY, IamPolicyDerivationCache } from "../policy-derivation-cache";

export class IamPolicyValidationError extends Error {
  constructor(readonly reason?: "document-limit") {
    super("Invalid IAM policy document");
    this.name = "IamPolicyValidationError";
  }
}
/** Inspect before stringify: reject cycles, prototype keys, accessors and unbounded object graphs. */
function assertJson(value: unknown): void {
  const seen = new Set<object>();
  let nodes = 0;
  const visit = (current: unknown, depth: number): void => {
    if (++nodes > IAM_POLICY_LIMITS.nodes || depth > IAM_POLICY_LIMITS.depth) throw new IamPolicyValidationError();
    if (current === null || typeof current === "boolean") return;
    if (typeof current === "string") {
      if (Buffer.byteLength(current) > IAM_POLICY_LIMITS.bytes) throw new IamPolicyValidationError();
      return;
    }
    if (typeof current === "number" && Number.isFinite(current)) return;
    if (typeof current !== "object" || seen.has(current)) throw new IamPolicyValidationError();
    if (
      !Array.isArray(current) &&
      Object.getPrototypeOf(current) !== Object.prototype &&
      Object.getPrototypeOf(current) !== null
    )
      throw new IamPolicyValidationError();
    seen.add(current);
    for (const key of Reflect.ownKeys(current)) {
      if (Array.isArray(current) && key === "length") continue;
      if (typeof key !== "string" || ["__proto__", "prototype", "constructor"].includes(key))
        throw new IamPolicyValidationError();
      const descriptor = Object.getOwnPropertyDescriptor(current, key)!;
      if (!("value" in descriptor) || !descriptor.enumerable) throw new IamPolicyValidationError();
      visit(descriptor.value, depth + 1);
    }
    seen.delete(current);
  };
  visit(value, 0);
}
export interface ParsedIamPolicy {
  document: NormalizedIamPolicyDocument;
  canonicalJson: string;
  documentHash: string;
}
const parsedPolicies = new IamPolicyDerivationCache<ParsedIamPolicy>(IAM_POLICY_CACHE_POLICY.parsed);
function inspectIamPolicyInput(input: unknown): { input: unknown; serialized: string } {
  if (typeof input === "string") {
    if (Buffer.byteLength(input) > IAM_POLICY_LIMITS.bytes) throw new IamPolicyValidationError();
    const source = inspectPolicyJson(input);
    if (source.diagnostics.length) throw new IamPolicyValidationError();
    input = source.input;
  }
  assertJson(input);
  const serialized = JSON.stringify(input);
  if (!serialized || Buffer.byteLength(serialized) > IAM_POLICY_LIMITS.bytes) throw new IamPolicyValidationError();
  return { input, serialized };
}
export function readIamPolicyJson(input: unknown): unknown {
  return inspectIamPolicyInput(input).input;
}
export function parseIamPolicy(input: unknown): ParsedIamPolicy {
  // Always reject unsafe objects, duplicate JSON keys and oversized input before a cache lookup.
  const source = inspectIamPolicyInput(input);
  return parsedPolicies.getOrCreate(source.serialized, () => {
    const parsed = iamPolicyDocumentSchema.safeParse(source.input);
    if (!parsed.success) throw new IamPolicyValidationError();
    const document = normalizeIamPolicy(parsed.data);
    const canonicalJson = JSON.stringify(document);
    // A compact NotAction must not persist an oversized expanded document.
    if (Buffer.byteLength(canonicalJson) > IAM_POLICY_LIMITS.bytes)
      throw new IamPolicyValidationError("document-limit");
    return { document, canonicalJson, documentHash: createHash("sha256").update(canonicalJson).digest("hex") };
  });
}
