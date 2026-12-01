import type { OAuthAuthorizationScopeDetailDto } from '@/client/types.gen'
import { ALL_PERMISSIONS } from '@/constant/permission'
import { getPermissionLabel, getPermissionTooltip } from '@/constant/permission-meta'
import { i18ns } from '@/locales'

export function localizeOAuthScope(detail: OAuthAuthorizationScopeDetailDto, description = false) {
  if (ALL_PERMISSIONS.includes(detail.scope as (typeof ALL_PERMISSIONS)[number])) {
    if (i18ns.locale === 'emoji') return `🛂 ${detail.scope}`
    return description
      ? getPermissionTooltip(detail.scope, i18ns.locale)
      : getPermissionLabel(detail.scope, i18ns.locale)
  }
  return i18ns.t((description ? detail.descriptionKey : detail.labelKey) as never)
}
