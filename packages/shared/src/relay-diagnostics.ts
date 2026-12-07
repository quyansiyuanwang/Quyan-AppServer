/** Both management views and their APIs use the same search window policy. */
export const RELAY_DIAGNOSTICS_WINDOW = {
  hourMs: 60 * 60 * 1000,
  liveHours: 1,
  maxHours: 24,
} as const
