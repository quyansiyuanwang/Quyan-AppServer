import { afterEach, describe, expect, it, vi } from "vitest";
import { IamPolicyDerivationCache } from "@/iam/policy-derivation-cache";

const options = { maxEntries: 2, maxBytes: 1024, ttlMs: 1000 };
afterEach(() => vi.useRealTimers());

describe("bounded IAM derivation LRU", () => {
  it("reuses recent entries and evicts the least recently used one", () => {
    const cache = new IamPolicyDerivationCache<string>(options);
    const a = vi.fn(() => "a"),
      b = vi.fn(() => "b"),
      c = vi.fn(() => "c");
    cache.getOrCreate("a", a);
    cache.getOrCreate("b", b);
    cache.getOrCreate("a", a);
    cache.getOrCreate("c", c);
    cache.getOrCreate("a", a);
    cache.getOrCreate("b", b);
    expect(a).toHaveBeenCalledOnce();
    expect(b).toHaveBeenCalledTimes(2);
    expect(c).toHaveBeenCalledOnce();
  });
  it("isolates the source, first return and subsequent mutable results", () => {
    const cache = new IamPolicyDerivationCache<{ rules: string[] }>(options);
    const source = { rules: ["fixture:read"] };
    const derive = vi.fn(() => source);
    cache.getOrCreate("key", derive).rules.push("fixture:write");
    const hit = cache.getOrCreate("key", derive);
    expect(hit).toEqual({ rules: ["fixture:read"] });
    hit.rules.length = 0;
    expect(cache.getOrCreate("key", derive)).toEqual({ rules: ["fixture:read"] });
    expect(derive).toHaveBeenCalledOnce();
  });
  it("misses on content changes immediately, regardless of the retention TTL", () => {
    const cache = new IamPolicyDerivationCache<string>(options);
    expect(cache.getOrCreate("permissions:allow", () => "allow")).toBe("allow");
    expect(cache.getOrCreate("permissions:deny", () => "deny")).toBe("deny");
  });
  it("expires at the retention boundary without extending TTL on hits", () => {
    vi.useFakeTimers();
    const cache = new IamPolicyDerivationCache<string>(options);
    const derive = vi.fn(() => "parsed");
    cache.getOrCreate("key", derive);
    vi.advanceTimersByTime(options.ttlMs - 1);
    cache.getOrCreate("key", derive);
    expect(derive).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    cache.getOrCreate("key", derive);
    expect(derive).toHaveBeenCalledTimes(2);
  });
  it("enforces the serialized payload budget, not just entry count", () => {
    const bytesPerEntry = ("a".length + JSON.stringify("value").length) * 2;
    const cache = new IamPolicyDerivationCache<string>({ ...options, maxBytes: bytesPerEntry, maxEntries: 10 });
    const a = vi.fn(() => "value");
    cache.getOrCreate("a", a);
    cache.getOrCreate("b", () => "value");
    cache.getOrCreate("a", a);
    expect(a).toHaveBeenCalledTimes(2);
  });
  it("does not retain oversized values or evict useful entries for them", () => {
    const cache = new IamPolicyDerivationCache<string>({ ...options, maxBytes: 40 });
    const small = vi.fn(() => "small"),
      large = vi.fn(() => "x".repeat(100));
    cache.getOrCreate("a", small);
    expect(cache.getOrCreate("b", large)).toHaveLength(100);
    cache.getOrCreate("b", large);
    cache.getOrCreate("a", small);
    expect(large).toHaveBeenCalledTimes(2);
    expect(small).toHaveBeenCalledOnce();
  });
  it("reclaims expired bytes before evicting a recent valid entry", () => {
    vi.useFakeTimers();
    const cache = new IamPolicyDerivationCache<string>(options);
    const recent = vi.fn(() => "recent");
    cache.getOrCreate("old", () => "old");
    vi.advanceTimersByTime(500);
    cache.getOrCreate("recent", recent);
    vi.advanceTimersByTime(500);
    cache.getOrCreate("new", () => "new");
    cache.getOrCreate("recent", recent);
    expect(recent).toHaveBeenCalledOnce();
  });
  it("never caches failures and can subsequently derive successfully", () => {
    const cache = new IamPolicyDerivationCache<string>(options);
    const fail = vi.fn(() => {
      throw new Error("fixture-invalid-policy");
    });
    expect(() => cache.getOrCreate("key", fail)).toThrow("fixture-invalid-policy");
    expect(() => cache.getOrCreate("key", fail)).toThrow("fixture-invalid-policy");
    expect(fail).toHaveBeenCalledTimes(2);
    expect(cache.getOrCreate("key", () => "valid")).toBe("valid");
  });
  it("can retain a valid empty legacy projection", () => {
    const cache = new IamPolicyDerivationCache<undefined>(options);
    const derive = vi.fn(() => undefined);
    expect(cache.getOrCreate("key", derive)).toBeUndefined();
    expect(cache.getOrCreate("key", derive)).toBeUndefined();
    expect(derive).toHaveBeenCalledOnce();
  });
  it.each([0, -1, 1.5, Infinity, NaN])("rejects invalid cache limits %s", (value) => {
    for (const key of Object.keys(options))
      expect(() => new IamPolicyDerivationCache({ ...options, [key]: value })).toThrow();
  });
});
