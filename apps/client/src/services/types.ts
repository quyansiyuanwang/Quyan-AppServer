export interface AuthStatus {
  signedIn: boolean
  username?: string
  serverOrigin?: string
}
export interface DeviceLoginStart {
  deviceCode: string
  userCode: string
  verificationUri: string
  verificationUriComplete: string
  expiresIn: number
  interval: number
}
export interface PkceLoginStart {
  authorizeUrl: string
  state: string
  expiresIn: number
}
export interface AccountOverview {
  username: string
  name?: string
  balance: number
  used: number
  total: number
}
export interface RelayToken {
  id: string
  name?: string
  token?: string
  status: number
  usedQuota: number
  createTime: string
  allowedModels?: string
}
export interface RelayTokenPage {
  items: RelayToken[]
  total: number
  page: number
  pageSize: number
}
