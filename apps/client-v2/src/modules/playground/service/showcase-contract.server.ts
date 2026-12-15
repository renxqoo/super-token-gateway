import 'server-only';
export class ShowcaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter?: string,
  ) {
    super(code);
  }
}
export interface ShowcaseQuery {
  locale: string;
  modelSlug: string;
  versionId: string;
  showcaseId: string;
  referenceId?: string;
}
