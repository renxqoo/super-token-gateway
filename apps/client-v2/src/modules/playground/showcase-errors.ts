export class ShowcasePreparationError extends Error {
  constructor(readonly code: 'showcaseChanged' | 'referenceFailed' | 'recipeUnavailable') {
    super(code);
  }
}
