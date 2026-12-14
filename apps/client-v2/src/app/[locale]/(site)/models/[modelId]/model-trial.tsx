import { AudioPlayground } from '../../../../../modules/playground/audio';
import { ImagePlayground } from '../../../../../modules/playground/image';
import { TextPlayground } from '../../../../../modules/playground/text';
import { VideoPlayground } from '../../../../../modules/playground/video';
import {
  projectAudioPlayground,
  projectTextPlayground,
  projectPlaygroundModel,
  projectVisualPlayground,
} from '../../../../../modules/playground/server';
import type { ModelCatalogResource, PublishedModel } from '../../../../../modules/models/server';
import { getLocaleMessages } from '../../../../../i18n/server';
import { readAvailableContent } from '../../../../../lib/content/server';
import { hasMessageNamespace } from '../../../../../i18n/message-contract';
import { createTranslator } from 'next-intl';

export function renderModelTrial(
  model: PublishedModel,
  catalog: ModelCatalogResource,
  locale: string,
) {
  return renderTrial(projectPlaygroundModel(model, catalog, locale));
}

type TrialContext = ReturnType<typeof projectPlaygroundModel>;

function renderTrial(context: TrialContext) {
  const { kind } = context.publication;
  if (kind === 'text') return <TextPlayground {...projectTextPlayground(context)} />;
  if (kind === 'audio') {
    const audio = projectAudioPlayground(context);
    return audio ? <AudioPlayground {...audio} /> : null;
  }
  if (kind === 'image' || kind === 'video') return renderVisual(kind, context);
  return null;
}

async function renderVisual(
  kind: 'image' | 'video',
  { model, catalog, detail, identity, publication }: TrialContext,
) {
  const messages = await readAvailableContent(getLocaleMessages(identity.locale));
  if (!messages) return null;
  if (!hasMessageNamespace(messages, 'playground')) {
    const t = createTranslator({ locale: identity.locale, messages, namespace: 'studio' });
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {t('unavailable')}
      </p>
    );
  }
  const t = createTranslator({ locale: identity.locale, messages, namespace: 'playground' });
  const { capabilities, ...props } = projectVisualPlayground(
    kind,
    { model, catalog, detail, identity, publication },
    {
      resolution: t('resolution'),
      aspectRatio: t('aspectRatio'),
      durationInSeconds: t('durationInSeconds'),
    },
  );
  return kind === 'image' ? (
    <ImagePlayground
      {...props}
      capabilities={capabilities?.kind === 'image' ? capabilities : undefined}
    />
  ) : (
    <VideoPlayground
      {...props}
      capabilities={capabilities?.kind === 'video' ? capabilities : undefined}
    />
  );
}
