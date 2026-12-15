import 'server-only';
export class PublicQuoteError extends Error {
  constructor(readonly reason: 'configuration' | 'invalid-response' | 'unavailable' | 'aborted') {
    super('Public model quotes are unavailable');
  }
}
