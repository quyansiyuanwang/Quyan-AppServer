import type { OAuthAuthorizationPreviewClientDto, OAuthAuthorizationScopeDetailDto } from "./oauth.dto";

export interface OAuthDeviceAuthorizationDto {
  client_id: string;
  scope?: string;
  /** @maxLength 100 */
  device_name?: string;
}
export interface OAuthDeviceAuthorizationResponseDto {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}
export interface OAuthDevicePreviewRequestDto {
  /** @maxLength 20 */
  user_code: string;
}
export interface OAuthDeviceDecisionDto extends OAuthDevicePreviewRequestDto {
  approve: boolean;
}
export interface OAuthDevicePreviewDto {
  client: OAuthAuthorizationPreviewClientDto;
  deviceName: string;
  userCode: string;
  requestedScopes: string[];
  scopeDetails: OAuthAuthorizationScopeDetailDto[];
  unavailableScopes: string[];
  expiresAt: string;
}
export interface OAuthDeviceDecisionResponseDto {
  status: "approved" | "denied";
}
export interface OAuthDeviceSessionDto {
  id: string;
  clientName: string;
  deviceName: string;
  scopes: string[];
  grantedAt: string;
  lastUsedAt: string;
  idleExpiresAt: string;
  revokedAt: string | null;
}
export interface OAuthDeviceSessionListDto {
  items: OAuthDeviceSessionDto[];
  total: number;
  page: number;
  pageSize: number;
}
