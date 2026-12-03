import type { RelayProbeAccountPublicRecord } from "@/store/relay/platform-relay-probe-account-read.repository";
import type { RelayChannelProbeAccountDto, RelayProbeAccountExpiryMode } from "@/api/dto/relay/relay-channel-probe.dto";
export function projectRelayProbeAccount(
  account: Omit<RelayProbeAccountPublicRecord, "updateTime">,
  cached: boolean,
): RelayChannelProbeAccountDto {
  if (account.credentialSource === "static") {
    return {
      id: account.id,
      name: account.name,
      credentialSource: "static",
      cached: false,
      hasCredentials: account.hasCredentials,
    };
  }
  return {
    id: account.id,
    name: account.name,
    credentialSource: "login",
    tokenPath: account.tokenPath,
    expiresPath: account.expiresPath ?? undefined,
    expiresMode: (account.expiresMode as RelayProbeAccountExpiryMode | null) ?? undefined,
    fallbackTtlSeconds: account.fallbackTtlSeconds,
    minLoginIntervalSeconds: account.minLoginIntervalSeconds,
    lastLoginAttemptAt: account.lastLoginAttemptAt ?? undefined,
    nextLoginAt: account.lastLoginAttemptAt
      ? new Date(account.lastLoginAttemptAt.getTime() + account.minLoginIntervalSeconds * 1000)
      : undefined,
    cached,
    hasCredentials: account.hasCredentials,
  };
}
