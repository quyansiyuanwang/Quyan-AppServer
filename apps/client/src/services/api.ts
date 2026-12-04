import { invoke } from '@tauri-apps/api/core'

export const authService = {
  status: () => invoke<import('./types').AuthStatus>('auth_status'),
  beginPkce: () => invoke<import('./types').PkceLoginStart>('begin_pkce_login'),
  beginDevice: (deviceName: string) =>
    invoke<import('./types').DeviceLoginStart>('begin_device_login', { deviceName }),
  pollDevice: (deviceCode: string) =>
    invoke<import('./types').AuthStatus>('poll_device_login', { deviceCode }),
  completePkce: (callbackUrl: string) =>
    invoke<import('./types').AuthStatus>('complete_pkce_callback', { callbackUrl }),
  refresh: () => invoke<import('./types').AuthStatus>('refresh_session'),
  signOut: () => invoke<void>('sign_out'),
}

export const accountService = {
  overview: () => invoke<import('./types').AccountOverview>('account_overview'),
}

export const relayService = {
  list: (page = 1) =>
    invoke<import('./types').RelayTokenPage>('list_relay_tokens', { page, pageSize: 20 }),
  create: (name: string) => invoke<import('./types').RelayToken>('create_relay_token', { name }),
  remove: (id: string) => invoke('delete_relay_token', { id }),
  channels: () => invoke('list_relay_channels'),
  usage: () => invoke('relay_usage'),
}
