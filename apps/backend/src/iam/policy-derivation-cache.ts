/** Internal memory/retention bounds, never an authorization freshness interval. */
export const IAM_POLICY_CACHE_POLICY = Object.freeze({
  parsed: Object.freeze({ maxEntries: 256, maxBytes: 8 * 1024 * 1024, ttlMs: 60_000 }),
  legacy: Object.freeze({ maxEntries: 256, maxBytes: 4 * 1024 * 1024, ttlMs: 60_000 }),
});

interface PolicyCacheOptions {
  maxEntries: number;
  /** Budget for UTF-16 key/serialized-value payloads; entry count also bounds object overhead. */
  maxBytes: number;
  ttlMs: number;
}
interface Entry<T> {
  value: T;
  bytes: number;
  expiresAt: number;
}

/** Content-addressed pure derivations only: no identities, database rows or Allow/Deny decisions.
 * Callers must validate current input before lookup. A changed input never hits an old value,
 * including writes from another process. Clone both ways to isolate mutable policy documents.
 */
export class IamPolicyDerivationCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private bytes = 0;

  constructor(private readonly options: PolicyCacheOptions) {
    if (Object.values(options).some((value) => !Number.isSafeInteger(value) || value <= 0))
      throw new Error("Policy cache requires positive integer limits");
  }

  getOrCreate(key: string, derive: () => T): T {
    const now = Date.now();
    const existing = this.entries.get(key);
    if (existing && existing.expiresAt > now) {
      this.entries.delete(key);
      this.entries.set(key, existing);
      return structuredClone(existing.value);
    }
    if (existing) this.remove(key);
    // Do not retain invalid inputs or failures. Derivation is synchronous, with no stale async fill.
    const value = derive();
    const bytes = (key.length + (JSON.stringify(value)?.length ?? 0)) * 2;
    if (bytes > this.options.maxBytes) return value;
    for (const [expiredKey, entry] of this.entries) if (entry.expiresAt <= now) this.remove(expiredKey);
    while (this.entries.size >= this.options.maxEntries || this.bytes + bytes > this.options.maxBytes)
      this.remove(this.entries.keys().next().value!);
    this.entries.set(key, { value: structuredClone(value), bytes, expiresAt: now + this.options.ttlMs });
    this.bytes += bytes;
    return value;
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(key);
  }
}
