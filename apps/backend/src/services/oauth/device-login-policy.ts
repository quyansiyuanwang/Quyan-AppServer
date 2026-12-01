/** RFC 8628 device authorization and sliding device session policy. */
export const DEVICE_LOGIN_POLICY = {
  grantType: "urn:ietf:params:oauth:grant-type:device_code",
  authorizationLifetimeSeconds: 10 * 60,
  pollIntervalSeconds: 5,
  slowdownSeconds: 5,
  accessLifetimeSeconds: 15 * 60,
  idleLifetimeSeconds: 180 * 24 * 60 * 60,
  userCodeAlphabet: "BCDFGHJKLMNPQRSTVWXYZ23456789",
  userCodeLength: 8,
  rateWindowSeconds: 60,
  authorizationLimit: 10,
  verificationLimit: 20,
} as const;
