import { useRequestStore } from '@/stores/request'
import { cache } from '@/utils/common'
import { checkApiResult } from '@/utils/service-utils'
import { sessionCoordinator } from '@/service/sessionCoordinator'
import { createOAuthDeviceControllerApi } from '@/client/services/o-auth-device-controller.gen'
import type {
  OAuthDevicePreviewDto,
  OAuthDeviceSessionListDto,
  OAuthDeviceDecisionResponseDto,
} from '@/client/types.gen'

const api = cache(() => createOAuthDeviceControllerApi(useRequestStore().getAxios()))
const options = async () => {
  const token = await sessionCoordinator.ensureSession()
  if (!token) throw new Error('Device authorization requires an authenticated session')
  return { customHeaders: { Authorization: `Bearer ${token}` } }
}

export class OAuthDeviceFrontendService {
  private static instance: OAuthDeviceFrontendService
  static getInstance() {
    return (this.instance ??= new OAuthDeviceFrontendService())
  }
  async preview(user_code: string) {
    return checkApiResult<{ data: OAuthDevicePreviewDto }>(
      await api().devicePreview({ body: { user_code } }, await options()),
      true,
    ).data
  }
  async decide(user_code: string, approve: boolean) {
    return checkApiResult<{ data: OAuthDeviceDecisionResponseDto }>(
      await api().deviceDecision({ body: { user_code, approve } }, await options()),
      true,
    ).data
  }
  async list(page: number, pageSize: number) {
    return checkApiResult<{ data: OAuthDeviceSessionListDto }>(
      await api().deviceSessions({ params: { page, pageSize } }, await options()),
      true,
    ).data
  }
  async revoke(id: string) {
    return checkApiResult(await api().revokeDeviceSession({ path: { id } }, await options()), true)
  }
}
