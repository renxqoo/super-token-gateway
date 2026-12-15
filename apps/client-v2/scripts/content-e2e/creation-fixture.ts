import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function creationShowcase(kind: string) {
  if (kind !== 'image' && kind !== 'video') return {};
  const result = visualShowcase(kind);
  const showcase = Array.from({ length: 6 }, (_, index) => ({
    ...result.showcase[0],
    id: `00000000-0000-4000-8000-${String((kind === 'video' ? 705 : 704) + index).padStart(12, '0')}`,
    key: `creation-example-${index}`,
    title: `${result.showcase[0].title}${index === 0 ? '' : ` ${index + 1}`}`,
  }));
  return {
    showcase,
    media: Object.fromEntries(
      showcase.flatMap((example) =>
        Object.entries(result.media).map(([path, asset]) => [
          path.replace(result.showcase[0].id, example.id),
          asset,
        ]),
      ),
    ),
  };
}

function visualShowcase(kind: 'image' | 'video') {
  const video = kind === 'video';
  const bytes = showcaseBytes(video);
  const id = `00000000-0000-4000-8000-${video ? '000000000705' : '000000000704'}`;
  const bindingId = `00000000-0000-4000-8000-${video ? '000000000305' : '000000000304'}`;
  const recipe = showcaseRecipe(video);
  const recipeHash = createHash('sha256')
    .update(JSON.stringify(canonical({ modelId: video ? 'runway' : 'nano-banana-pro', ...recipe })))
    .digest('hex');
  const result = {
    showcase: [
      {
        id,
        key: 'creation-example',
        title: video ? 'Published camera study' : 'Published blue artwork',
        description: 'Published example for this model.',
        usage: 'remix',
        previewContext: null,
        recipe,
        recipeHash,
        reuseNotice: 'Fixture inputs may be reused in isolated tests.',
        mediaType: kind,
        media: bindingId,
        poster: video ? '00000000-0000-4000-8000-000000000306' : null,
        alt: 'Published creation artwork',
        outputText: null,
        provenance: {
          kind: 'model-output',
          sourceLabel: 'CMS published example',
          sourceUrl: null,
          createdAt: null,
        },
      },
    ],
    media: showcaseAssets(video, { id, bindingId, bytes }),
  };
  return result;
}

function showcaseBytes(video: boolean) {
  return readFileSync(
    video
      ? 'public/assets/model-pages/pottery-camera-study.mp4'
      : 'scripts/content-e2e/fixtures/model.png',
  );
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => compareKeys(a, b))
        .map(([key, child]) => [key, canonical(child)]),
    );
  return value;
}

function showcaseRecipe(video: boolean) {
  return video
    ? {
        operation: 'video.text-to-video' as const,
        prompt: 'A gentle camera move around a ceramic bowl',
        settings: { resolution: '720p', durationSeconds: 5, aspectRatio: '16:9' },
        references: [],
      }
    : {
        operation: 'image.generate' as const,
        prompt: 'Blue mountains beneath a silver moon',
        settings: { resolution: '2K', aspectRatio: '16:9' },
        references: [],
      };
}
function compareKeys(a: string, b: string) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function showcaseAssets(
  video: boolean,
  { id, bindingId, bytes }: { id: string; bindingId: string; bytes: Buffer },
) {
  const output = {
    bindingId,
    mediaDocumentId: id,
    url: `/v1/public/media/${bindingId}`,
    mimeType: video ? 'video/mp4' : 'image/png',
    bytes: bytes.length,
    digest: createHash('sha256').update(bytes).digest('hex'),
    width: video ? null : 32,
    height: video ? null : 32,
    alt: 'Published creation artwork',
  };
  const media = { [`showcase.${id}.media`]: output };
  if (video) {
    const poster = readFileSync('public/assets/model-pages/product-studio.webp');
    const posterId = '00000000-0000-4000-8000-000000000306';
    media[`showcase.${id}.poster`] = {
      bindingId: posterId,
      mediaDocumentId: posterId,
      url: `/v1/public/media/${posterId}`,
      mimeType: 'image/webp',
      bytes: poster.length,
      digest: createHash('sha256').update(poster).digest('hex'),
      width: 960,
      height: 600,
      alt: 'Published video poster',
    };
  }
  return media;
}
