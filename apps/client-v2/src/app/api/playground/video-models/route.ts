import {
  getPublishedModels,
  getPublishedModel,
  readModelCatalog,
  type PublishedModelCard,
} from '../../../../modules/models/server';
import { allowsOperation, operations } from '../../../../modules/playground';
import { playgroundPublication } from '../../../../modules/playground/server';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const query = new URL(request.url).searchParams;
  const locale = query.get('locale');
  if (
    !locale ||
    !/^[a-z]{2,8}(?:-[a-zA-Z0-9]{2,8})*$/.test(locale) ||
    [...query.keys()].some((name) => name !== 'locale' || query.getAll(name).length !== 1)
  )
    return Response.json({ error: 'invalid_input' }, { headers, status: 400 });
  try {
    const page = await getPublishedModels(
      locale,
      {
        task: 'video-generation',
        input: 'image',
        output: 'video',
        limit: 20,
      },
      { signal: request.signal },
    );
    const models = await Promise.all(
      page.docs.map((card) => readVideoChoice(locale, card, request.signal)),
    );
    return Response.json({ models: models.filter((value) => value !== null) }, { headers });
  } catch {
    return Response.json({ error: 'models_unavailable' }, { headers, status: 503 });
  }
}

async function readVideoChoice(locale: string, card: PublishedModelCard, signal: AbortSignal) {
  const [model, catalog] = await Promise.all([
    getPublishedModel(locale, card.slug, signal),
    readModelCatalog(card.modelId, signal, locale),
  ]);
  if (
    !model ||
    model.modelId !== card.modelId ||
    catalog.status !== 'available' ||
    !catalog.detail?.available ||
    catalog.detail.modelName !== card.modelId
  )
    return null;
  const publication = playgroundPublication(model);
  const visual = catalog.detail.mediaGeneration;
  if (
    !allowsOperation(publication, operations.animate) ||
    visual?.kind !== 'video' ||
    visual.modelId !== model.modelId ||
    !visual.references
  )
    return null;
  return {
    model: {
      id: model.modelId,
      slug: model.slug,
      locale,
      name: model.name,
      logo: model.logo?.url,
      referenceFields: publication.fields,
    },
    capabilities: {
      ...visual,
      text: visual.text && allowsOperation(publication, operations.video),
      references: 1,
    },
    rates: [],
  };
}
