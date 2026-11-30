// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'

const { ensureCaptchaTrustMock, warmupCaptchaTrustMock } = vi.hoisted(() => ({
  ensureCaptchaTrustMock: vi.fn(async () => false),
  warmupCaptchaTrustMock: vi.fn(() => new Promise<void>(() => undefined)),
}))

vi.mock('@/service/captchaDialogService', () => ({
  ensureCaptchaTrust: ensureCaptchaTrustMock,
  warmupCaptchaTrust: warmupCaptchaTrustMock,
}))

vi.mock('@/service/configService', () => ({
  configService: {
    getRegistrationStatus: vi.fn(async () => true),
  },
}))

vi.mock('@/service/legalPolicyService', () => ({
  legalPolicyService: {
    getCurrentPolicies: vi.fn(async () => []),
  },
}))

vi.mock('@/service/passkeyService', () => ({
  passkeyService: {
    isSupported: vi.fn(() => false),
  },
}))

vi.mock('@/stores/waterMarkTextStore', () => ({
  useWaterMarkTextStore: () => ({
    setText: vi.fn(),
  }),
}))

vi.mock('@/router', () => ({
  default: {
    push: vi.fn(),
    replace: vi.fn(),
  },
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({
    name: 'login',
    query: {},
  }),
}))

vi.mock('@/locales', () => ({
  i18ns: {
    t: (key: string) => key,
    or_t: (_cond: boolean, a: string, _b: string) => a,
  },
  // 修复入口链接会带上当前语言（/repair.html?locale=…），mock 必须一并提供
  getLocale: () => 'zh-CN',
}))

vi.mock('@/utils/notification', () => ({
  Notification: {
    notify: vi.fn(),
  },
}))

vi.mock('@/utils/typedLocalStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/typedLocalStorage')>()
  return {
    ...actual,
    TypedLocalStorage: {
      ...actual.TypedLocalStorage,
      get: vi.fn(() => null),
      set: vi.fn(),
    },
  }
})

vi.mock('@/utils/encryption', () => ({
  md5: (value: string) => value,
}))

vi.mock('@/components/common/MarkdownRenderer.vue', () => ({
  default: {
    name: 'MarkdownRenderer',
    template: '<div />',
    props: ['content'],
  },
}))

vi.mock('@/composables/usePageDevice', () => ({
  usePageDevice: () => ({
    isDesktop: true,
  }),
}))

import LoginOrRegisterView from '@/views/auth/LoginOrRegisterView.vue'
import { useLoginOrRegister } from '@/views/auth/login-or-register/useLoginOrRegister'
import { authorizationService } from '@/service/authorizationService'
import { Notification } from '@/utils/notification'
import { twoFactorOverlayService } from '@/service/twoFactorOverlayService'
import router from '@/router'
import * as centralLoginService from '@/service/centralLoginService'
import { CustomCode } from '@/constant/custom-code'

const LoginHarness = defineComponent({
  setup: () => ({ state: useLoginOrRegister() }),
  template: '<div />',
})

describe('LoginOrRegisterView Turnstile UX', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not request captcha trust on mount for login flow', async () => {
    const wrapper = mount(LoginOrRegisterView)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(wrapper.exists()).toBe(true)
    expect(ensureCaptchaTrustMock).not.toHaveBeenCalled()
    expect(warmupCaptchaTrustMock).toHaveBeenCalledWith('login')
  })

  it('shows validation errors returned for a nickname entered as the username', async () => {
    vi.spyOn(authorizationService, 'login').mockResolvedValue({
      code: 422,
      message: '参数验证失败',
    } as any)

    const wrapper = mount(LoginHarness)
    const state = (wrapper.vm as any).state
    state.formRef.value = { validate: vi.fn(async () => true) }
    state.loginForm.username = '显示昵称'
    state.loginForm.password = 'password'
    state.loginForm.agreedToLegalPolicies = true

    await state.handleSubmit()

    expect(Notification.notify).toHaveBeenCalledWith('error', '参数验证失败', 'error')
  })

  it('opens 2FA over the registration form without navigating or losing its values', async () => {
    const openSpy = vi.spyOn(twoFactorOverlayService, 'open').mockReturnValue(true)
    const registerSpy = vi.spyOn(authorizationService, 'register').mockResolvedValue({
      code: 0,
      data: { requiresTwoFactor: true, challengeToken: 'registration-challenge' },
    } as any)
    const wrapper = mount(LoginHarness)
    const state = (wrapper.vm as any).state
    state.mode.value = 'register'
    state.formRef.value = { validate: vi.fn(async () => true) }
    state.registerForm.username = 'my-username'
    state.registerForm.password = 'not-submitted-again'
    state.registerForm.agreedToLegalPolicies = true

    await state.handleSubmit()

    expect(openSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        challengeToken: 'registration-challenge',
        authEntry: 'register',
        purpose: 'login',
      }),
    )
    expect(router.push).not.toHaveBeenCalled()
    expect(state.registerForm.username).toBe('my-username')
    expect(state.registerForm.password).toBe('not-submitted-again')
    wrapper.unmount()
    registerSpy.mockRestore()
    openSpy.mockRestore()
  })

  it('submits policy acceptance and continues login when the checkbox is already checked', async () => {
    const challenge = {
      requiresPolicyConsent: true as const,
      challengeToken: 'test-policy-challenge',
      expiresIn: 600,
    }
    const loginSpy = vi.spyOn(authorizationService, 'login').mockResolvedValue({
      code: CustomCode.POLICY_CONSENT_REQUIRED,
      data: challenge,
    })
    const acceptSpy = vi.spyOn(authorizationService, 'acceptPolicyConsent').mockResolvedValue({
      access_token: 'test-access',
      user: { username: 'test-user' },
    } as any)
    const centralLoginSpy = vi
      .spyOn(centralLoginService, 'completeCentralLogin')
      .mockResolvedValue(true)
    const wrapper = mount(LoginHarness)
    try {
      const state = (wrapper.vm as any).state
      state.formRef.value = { validate: vi.fn(async () => true) }
      state.loginForm.username = 'test-user'
      state.loginForm.password = 'test-password'
      await nextTick()
      state.loginForm.agreedToLegalPolicies = true

      await state.handleSubmit()

      expect(loginSpy).toHaveBeenCalledWith(
        'test-user',
        'test-password',
        true,
        expect.any(Function),
        expect.any(Function),
      )
      expect(acceptSpy).toHaveBeenCalledExactlyOnceWith(challenge.challengeToken)
      expect(centralLoginSpy).toHaveBeenCalledOnce()
      expect(Notification.notify).not.toHaveBeenCalled()
      expect(state.policyDialogVisible.value).toBe(false)
      expect(state.loading.value).toBe(false)
    } finally {
      wrapper.unmount()
      loginSpy.mockRestore()
      acceptSpy.mockRestore()
      centralLoginSpy.mockRestore()
    }
  })

  it('keeps the repair entry in the card footer instead of the title slot', async () => {
    const wrapper = mount(LoginOrRegisterView)
    await new Promise((resolve) => setTimeout(resolve, 0))

    const card = wrapper.find('.login-card')
    const entry = card.find('.repair-entry')
    expect(entry.exists()).toBe(true)

    // The top slot of the card is the title/brand, not a troubleshooting link.
    const body = card.element.querySelector('.el-card__body') ?? card.element
    expect(body.firstElementChild?.classList.contains('login-title')).toBe(true)

    // It belongs with the small print, below the form and its notices.
    const html = card.html()
    expect(html.indexOf('repair-entry')).toBeGreaterThan(html.indexOf('captcha-notice'))
    expect(entry.find('a').attributes('href')).toBe('/repair.html?locale=zh-CN')
  })
})
