export const RELAY_PROXY_PROMPT_PREVIEW_MAX_LENGTH = 500;
export const RELAY_PROXY_DESCRIPTION_MAX_LENGTH = 200;

export const RELAY_RESPONSE_USAGE_LIMITS = {
  metadataBytes: 64 * 1024,
  nestingDepth: 128,
} as const;
