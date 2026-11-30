/** Drawer-local suggestions only. Saving always performs fresh server-side validation. */
export const RELAY_MODEL_MAPPING_EDITOR_POLICY = Object.freeze({
  debounceMs: 300,
  pageSize: 20,
  cachedPages: 32,
  cacheLifetimeMs: 30_000,
})
