import { afterEach, describe, expect, it, vi } from "vitest";
import { parseIamPolicy, IamPolicyValidationError } from "@/iam/parser/policy-parser";
import { iamPolicyDocumentSchema } from "@/iam/parser/policy-schema";

const policy = (Sid: string) => ({
  Version: "1",
  Statement: { Sid, Effect: "Allow", Action: "quyan:ram:ReadUser", Resource: "*" },
});
afterEach(() => vi.restoreAllMocks());

describe("content-addressed parsed policy LRU", () => {
  it("reuses expensive validation for identical fresh objects and equivalent JSON input", () => {
    const validate = vi.spyOn(iamPolicyDocumentSchema, "safeParse");
    const first = parseIamPolicy(policy("LruRepeatedInput"));
    expect(parseIamPolicy(policy("LruRepeatedInput"))).toEqual(first);
    expect(parseIamPolicy(JSON.stringify(policy("LruRepeatedInput")))).toEqual(first);
    expect(validate).toHaveBeenCalledOnce();
  });
  it("revalidates changed input immediately and never caches malformed policies", () => {
    const input = policy("LruChangedInput");
    const validate = vi.spyOn(iamPolicyDocumentSchema, "safeParse");
    const allow = parseIamPolicy(input);
    input.Statement.Effect = "Deny";
    const deny = parseIamPolicy(input);
    expect(deny.document.Statement[0]!.Effect).toBe("Deny");
    expect(deny.documentHash).not.toBe(allow.documentHash);
    input.Statement.Action = "fixture:unknown";
    expect(() => parseIamPolicy(input)).toThrow(IamPolicyValidationError);
    expect(() => parseIamPolicy(input)).toThrow(IamPolicyValidationError);
    expect(validate).toHaveBeenCalledTimes(4);
  });
  it("cannot be poisoned through the returned document, JSON or hash", () => {
    const input = policy("LruReturnIsolation");
    const first = parseIamPolicy(input);
    const expected = structuredClone(first);
    first.document.Statement[0]!.Action.push("fixture:unknown");
    first.canonicalJson = "fixture-corrupted-json";
    first.documentHash = "fixture-corrupted-hash";
    expect(parseIamPolicy(input)).toEqual(expected);
    const hit = parseIamPolicy(input);
    hit.document.Statement.length = 0;
    expect(parseIamPolicy(input)).toEqual(expected);
  });
  it("still rejects duplicate JSON keys and unsafe objects after warming the same serialized content", () => {
    const input = policy("LruUnsafeWarmInput");
    parseIamPolicy(input);
    const duplicate = JSON.stringify(input).replace('"Version":"1"', '"Version":"1","Version":"1"');
    expect(() => parseIamPolicy(duplicate)).toThrow(IamPolicyValidationError);
    expect(() => parseIamPolicy(Object.assign(Object.create({}), input))).toThrow(IamPolicyValidationError);
    const getter = vi.fn(() => input.Statement);
    const accessor = { ...input };
    Object.defineProperty(accessor, "Statement", { enumerable: true, get: getter });
    expect(() => parseIamPolicy(accessor)).toThrow(IamPolicyValidationError);
    expect(getter).not.toHaveBeenCalled();
    const hidden = { ...input };
    Object.defineProperty(hidden, "extra", { value: "fixture-hidden-property", enumerable: false });
    expect(() => parseIamPolicy(hidden)).toThrow(IamPolicyValidationError);
  });
});
