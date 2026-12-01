export class OAuthProtocolError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly error: string,
    public readonly errorDescription: string,
  ) {
    super(errorDescription);
  }
}
