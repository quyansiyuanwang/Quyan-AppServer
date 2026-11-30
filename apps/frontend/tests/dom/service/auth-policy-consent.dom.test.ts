// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { CustomCode } from '@/constant/custom-code'

const { requestMock, completeLoginMock } = vi.hoisted(() => ({
  requestMock: { post: vi.fn(), get: vi.fn() },
  completeLoginMock: vi.fn(),
}))

vi.mock('@/stores/request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/request')>()),
  useRequestStore: () => ({ getAxios: () => requestMock }),
}))
vi.mock('@/service/passwordEncryptionService', () => ({
  passwordEncryptionService: {
    runWithRetry: (_password: string, submit: (credential: unknown) => Promise<unknown>) =>
      submit({ algorithm: 'RSA-OAEP-256', keyId: 'test-key', ciphertext: 'test-ciphertext' }),
  },
}))
vi.mock('@/service/sessionCoordinator', () => ({
  sessionCoordinator: { completeLogin: completeLoginMock },
}))

import { authorizationService } from '@/service/authorizationService'
import { twoFactorAuthService } from '@/service/twoFactor/twoFactorAuthService'
import { passkeyService } from '@/service/passkeyService'
import { socialAuthService } from '@/service/socialAuthService'
import { MyAxios } from '@/stores/request'
import { toServiceError } from '@/utils/error-utils'

const challenge = {
  requiresPolicyConsent: true as const,
  challengeToken: 'test-policy-challenge',
  expiresIn: 600,
}
const envelope = {
  code: CustomCode.POLICY_CONSENT_REQUIRED,
  message: 'Please accept the latest legal policies',
  data: challenge,
}

describe('legal policy consent authentication continuation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    requestMock.post.mockReset()
    requestMock.get.mockReset()
    sessionStorage.clear()
  })

  it.each(['http-401', 'business-envelope'] as const)(
    'returns the %s challenge without issuing a session before explicit acceptance',
    async (transport) => {
      const client = new MyAxios('https://backend.example.test', 1000)
      const instance: any = client.getAxios()
      const interceptor = instance.interceptors.response.handlers[0]
      requestMock.post.mockImplementationOnce(() => {
        const config = { url: '/v1/auth/login', errorPresentation: 'local' }
        if (transport === 'business-envelope') {
          return interceptor.fulfilled({ data: envelope, status: 200, config })
        }
        return interceptor.rejected(
          Object.assign(new Error('Request failed with status code 401'), {
            config,
            response: { status: 401, data: envelope },
          }),
        )
      })

      await expect(authorizationService.login('test-user', 'test-password', true)).resolves.toEqual(
        expect.objectContaining({ code: CustomCode.POLICY_CONSENT_REQUIRED, data: challenge }),
      )
      expect(completeLoginMock).not.toHaveBeenCalled()
      expect(requestMock.post).toHaveBeenCalledOnce()

      const authData = { access_token: 'test-access', user: { username: 'test-user' } }
      requestMock.post.mockResolvedValueOnce({ code: CustomCode.OK, data: authData })
      await expect(
        authorizationService.acceptPolicyConsent(challenge.challengeToken),
      ).resolves.toEqual(authData)
      expect(requestMock.post).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: 'AuthControllerAcceptPolicyConsent' }),
        { body: { challengeToken: challenge.challengeToken, agreedToLegalPolicies: true } },
        undefined,
      )
      expect(completeLoginMock).toHaveBeenCalledExactlyOnceWith(authData)
    },
  )

  it('does not send login credentials when consent is unchecked', async () => {
    await expect(
      authorizationService.login('test-user', 'test-password', false),
    ).rejects.toMatchObject({
      code: CustomCode.VALIDATION_FAILED,
    })
    expect(requestMock.post).not.toHaveBeenCalled()
    expect(completeLoginMock).not.toHaveBeenCalled()
  })

  it.each(['two-factor', 'passkey', 'external'] as const)(
    'preserves a rejected policy challenge after %s authentication',
    async (method) => {
      const error = Object.assign(new Error('HTTP 401'), {
        response: { status: 401, data: envelope },
      })
      requestMock.post.mockRejectedValueOnce(error)
      requestMock.get.mockRejectedValueOnce(error)
      const result =
        method === 'two-factor'
          ? twoFactorAuthService.verifyLoginChallenge({
              challengeToken: 'test-2fa',
              code: '123456',
            })
          : method === 'passkey'
            ? passkeyService.verifyAuth('test-passkey-session', {} as any)
            : socialAuthService.externalAuthCallback('github', 'test-code', 'test-state')

      await expect(result).resolves.toEqual(challenge)
      expect(completeLoginMock).not.toHaveBeenCalled()
    },
  )

  it('keeps invalid credentials and expired consent sessions as failures', async () => {
    const error = toServiceError({
      code: CustomCode.LOGIN_AUTH_FAILED,
      message: 'Invalid credentials',
    })
    requestMock.post.mockRejectedValueOnce(error)
    await expect(authorizationService.login('test-user', 'test-password', true)).rejects.toBe(error)

    requestMock.post.mockRejectedValueOnce(error)
    await expect(authorizationService.acceptPolicyConsent('expired-challenge')).rejects.toBe(error)
    expect(completeLoginMock).not.toHaveBeenCalled()
  })
})
