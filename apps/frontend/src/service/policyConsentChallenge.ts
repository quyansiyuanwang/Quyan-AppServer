import type { PolicyConsentRequiredData } from '@/client/types.gen'
import { CustomCode } from '@/constant/custom-code'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export const isPolicyConsentPayload = (value: unknown): value is PolicyConsentRequiredData =>
  isRecord(value) &&
  value.requiresPolicyConsent === true &&
  typeof value.challengeToken === 'string' &&
  value.challengeToken.trim().length > 0 &&
  typeof value.expiresIn === 'number' &&
  Number.isFinite(value.expiresIn) &&
  value.expiresIn > 0

/** Only auth callers may recover this challenge; it is not a successful login. */
export const recoverPolicyConsentChallenge = (
  error: unknown,
): {
  code: CustomCode.POLICY_CONSENT_REQUIRED
  data: PolicyConsentRequiredData
  message?: string
} => {
  if (isRecord(error)) {
    // HTTP errors retain the envelope in response.data; business errors expose it directly.
    const envelope = isRecord(error.response) ? error.response.data : error
    if (
      isRecord(envelope) &&
      envelope.code === CustomCode.POLICY_CONSENT_REQUIRED &&
      isPolicyConsentPayload(envelope.data)
    ) {
      return {
        code: CustomCode.POLICY_CONSENT_REQUIRED,
        data: envelope.data,
        message: typeof envelope.message === 'string' ? envelope.message : undefined,
      }
    }
  }
  throw error
}
