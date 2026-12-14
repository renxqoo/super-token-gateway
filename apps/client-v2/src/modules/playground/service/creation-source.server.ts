import 'server-only';
import { creationSourceSchema } from '../creation-source';
import { getPublishedModel } from '../../models/server';

export async function verifiedCreationSource(
  value: unknown,
  target: { locale: string; modelSlug: string; model: string },
  cancellation: AbortSignal,
) {
  const parsed = creationSourceSchema.safeParse(value);
  if (!parsed.success) return '';
  const encoded = Buffer.from(JSON.stringify(parsed.data)).toString('base64url');
  if (Buffer.byteLength(encoded) > 1024) return '';
  try {
    const model = await getPublishedModel(
      target.locale,
      target.modelSlug,
      AbortSignal.any([cancellation, AbortSignal.timeout(3000)]),
    );
    const source = parsed.data;
    if (
      model.modelId !== target.model ||
      model.id !== source.modelDocumentId ||
      model.revision !== source.modelVersionId ||
      !model.showcase.some(
        (item) =>
          item.id === source.showcaseId &&
          item.usage === 'remix' &&
          item.recipeHash === source.recipeHash,
      )
    )
      return '';
    return encoded;
  } catch {
    return '';
  }
}
