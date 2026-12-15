export type ContentReadFailure =
  | 'not-found'
  | 'rejected'
  | 'unavailable'
  | 'invalid-response'
  | 'configuration';

const contentReadErrorBrand = Symbol.for('oneaster.contentReadError.v1');
const contentReadFailures = new Set<string>([
  'not-found',
  'rejected',
  'unavailable',
  'invalid-response',
  'configuration',
]);

export class ContentReadError extends Error {
  readonly [contentReadErrorBrand] = true;

  constructor(
    readonly reason: ContentReadFailure,
    readonly upstreamStatus?: number,
    readonly retryAfter?: string,
  ) {
    super(`Public content ${reason}`);
    this.name = 'ContentReadError';
  }

  static [Symbol.hasInstance](value: unknown): boolean {
    if (typeof value !== 'object' || value === null) return false;
    if (Function.prototype[Symbol.hasInstance].call(this, value)) return true;
    if (this !== ContentReadError) return false;
    const reason: unknown = Reflect.get(value, 'reason');
    return (
      Reflect.get(value, contentReadErrorBrand) === true &&
      typeof reason === 'string' &&
      contentReadFailures.has(reason)
    );
  }
}
