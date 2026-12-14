import { expect, test } from 'vitest';
import { supportsShowcaseRecipe } from '../showcase-eligibility';
import type { VisualCapabilities } from '../contract';
import type { ShowcaseRecipe } from '../../models';
const image: VisualCapabilities = {
  kind: 'image',
  modelId: 'image',
  text: true,
  references: 2,
  minPrompt: 1,
  maxPrompt: 20000,
  specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
};
const video: VisualCapabilities = {
  kind: 'video',
  modelId: 'video',
  text: true,
  references: 1,
  minPrompt: 0,
  maxPrompt: 20000,
  specifications: [{ resolution: '720p', durations: [5] }],
  aspectRatios: ['16:9'],
  generateAudio: true,
  cameraFixed: true,
  supportsLastFrame: null,
};
const reference = (role: 'reference' | 'first_frame' | 'last_frame') => ({
  id: role,
  media: role,
  role,
});
const recipes: ShowcaseRecipe[] = [
  {
    operation: 'image.generate',
    prompt: 'Image',
    settings: { resolution: '1K', aspectRatio: '1:1' },
    references: [],
  },
  {
    operation: 'image.edit',
    prompt: 'Edit',
    settings: { resolution: '1K', aspectRatio: '1:1' },
    references: [reference('reference')],
  },
  {
    operation: 'video.text-to-video',
    prompt: 'Video',
    settings: {
      resolution: '720p',
      durationSeconds: 5,
      aspectRatio: '16:9',
      cameraFixed: false,
      generateAudio: false,
    },
    references: [],
  },
  {
    operation: 'video.image-to-video',
    prompt: '',
    settings: { resolution: '720p', durationSeconds: 5, generateAudio: false },
    references: [reference('first_frame')],
  },
];
test.each(recipes)(
  'complete $operation recipes retain explicit false values and match the current capability',
  (recipe) => {
    expect(
      supportsShowcaseRecipe(recipe, recipe.operation.startsWith('image.') ? image : video),
    ).toBe(true);
  },
);
test('missing aspect ratios and optional capability choices cannot borrow a default or the old draft', () => {
  expect(
    supportsShowcaseRecipe(
      {
        operation: 'image.generate',
        prompt: 'Image',
        settings: { resolution: '1K' },
        references: [],
      },
      image,
    ),
  ).toBe(false);
  expect(
    supportsShowcaseRecipe(
      {
        operation: 'video.text-to-video',
        prompt: 'Video',
        settings: { resolution: '720p', durationSeconds: 5, aspectRatio: '16:9' },
        references: [],
      },
      video,
    ),
  ).toBe(false);
});
test.each([undefined, null, false])(
  'last frame support %s never guesses an executable anonymous recipe',
  (supportsLastFrame) => {
    const recipe = {
      ...recipes[3],
      references: [reference('first_frame'), reference('last_frame')],
    };
    expect(supportsShowcaseRecipe(recipe, { ...video, supportsLastFrame })).toBe(false);
    expect(supportsShowcaseRecipe(recipe, { ...video, supportsLastFrame: true })).toBe(true);
  },
);
