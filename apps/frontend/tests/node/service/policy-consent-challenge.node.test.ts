import { describe, expect, it } from 'vitest'
import { CustomCode } from '@/constant/custom-code'
import {
  isPolicyConsentPayload,
  recoverPolicyConsentChallenge,
} from '@/service/policyConsentChallenge'

const payload = {
  requiresPolicyConsent: true,
  challengeToken: 'test-consent-challenge',
  expiresIn: 600,
}

describe('policy consent challenge recovery', () => {
  it('recognizes the complete server challenge', () => {
    expect(isPolicyConsentPayload(payload)).toBe(true)
  })

  it.each([
    undefined,
    null,
    {},
    { ...payload, requiresPolicyConsent: false },
    { ...payload, challengeToken: '' },
    { ...payload, challengeToken: '   ' },
    { ...payload, challengeToken: 1 },
    { ...payload, expiresIn: undefined },
    { ...payload, expiresIn: '600' },
    { ...payload, expiresIn: 0 },
    { ...payload, expiresIn: -1 },
    { ...payload, expiresIn: NaN },
    { ...payload, expiresIn: Infinity },
  ])('rejects malformed payload %#', (value) => {
    expect(isPolicyConsentPayload(value)).toBe(false)
    const error = Object.assign(new Error('Invalid challenge'), {
      response: { data: { code: CustomCode.POLICY_CONSENT_REQUIRED, data: value } },
    })
    expect(() => recoverPolicyConsentChallenge(error)).toThrow(error)
  })

  it('recovers a normalized business error without an HTTP response', () => {
    const error = Object.assign(new Error('Consent required'), {
      code: CustomCode.POLICY_CONSENT_REQUIRED,
      data: payload,
    })
    expect(recoverPolicyConsentChallenge(error)).toEqual({
      code: CustomCode.POLICY_CONSENT_REQUIRED,
      data: payload,
      message: error.message,
    })
  })

  it.each([CustomCode.LOGIN_AUTH_FAILED, CustomCode.AUTH_FAILED, CustomCode.VALIDATION_FAILED])(
    'does not recover unrelated business code %s even with a challenge-shaped payload',
    (code) => {
      const error = Object.assign(new Error('Authentication failed'), {
        response: { data: { code, data: payload } },
      })
      expect(() => recoverPolicyConsentChallenge(error)).toThrow(error)
    },
  )

  it('does not use top-level fields to override a conflicting HTTP error', () => {
    const error = Object.assign(new Error('Authentication failed'), {
      code: CustomCode.POLICY_CONSENT_REQUIRED,
      data: payload,
      response: { data: { code: CustomCode.LOGIN_AUTH_FAILED } },
    })
    expect(() => recoverPolicyConsentChallenge(error)).toThrow(error)
  })

  it('preserves network errors unchanged', () => {
    const error = Object.assign(new Error('Offline'), { code: 'ERR_NETWORK' })
    expect(() => recoverPolicyConsentChallenge(error)).toThrow(error)
  })
})
