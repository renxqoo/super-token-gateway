import { act } from '@testing-library/react';
import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { expect, test } from 'vitest';
import { useImageConfiguration } from '../use-image-configuration';
import { useVideoConfiguration } from '../use-video-configuration';
import { createContinuationMemory } from '../creation-continuation';
import { remixShowcaseFixture } from '../../models/testing';
import type { ImageCapabilities, VideoCapabilities } from '../contract';
import type { PreparedShowcase } from '../showcase-manifest';
const model = { id: 'model', slug: 'model', locale: 'en', name: 'Model' };
const image: ImageCapabilities = {
  kind: 'image',
  modelId: model.id,
  text: true,
  references: 1,
  minPrompt: 1,
  maxPrompt: 1000,
  specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
};
const video: VideoCapabilities = {
  kind: 'video',
  modelId: model.id,
  text: true,
  references: 1,
  minPrompt: 1,
  maxPrompt: 1000,
  specifications: [{ resolution: '720p', durations: [5] }],
  aspectRatios: ['16:9'],
  cameraFixed: true,
  generateAudio: true,
};
const frame = new File(['original'], 'original-first.png', { type: 'image/png' });
test.each([true, false, undefined])(
  'applying a complete video recipe preserves boolean %s and frame roles through refresh, capture and restore',
  (value) => {
    const caps = { ...video, generateAudio: value !== undefined, cameraFixed: value !== undefined };
    const recipe = {
      operation: 'video.text-to-video' as const,
      prompt: 'Exact video',
      settings: {
        resolution: '720p',
        durationSeconds: 5,
        aspectRatio: '16:9',
        ...(value !== undefined && { generateAudio: value, cameraFixed: value }),
      },
      references: [],
    };
    const item = remixShowcaseFixture(recipe);
    const prepared: PreparedShowcase = {
      recipe,
      capabilities: caps,
      files: [],
      rates: [],
      source: {
        modelDocumentId: 'document',
        modelVersionId: 'version',
        showcaseId: item.id,
        recipeHash: item.recipeHash ?? '',
        applyId: 'apply',
        modified: false,
      },
    };
    const rendered = renderHook(
      ({ current }) => useVideoConfiguration(model, null, { capabilities: current }),
      { initialProps: { current: caps } },
    );
    act(() => {
      rendered.result.current.setAnimate(true);
      rendered.result.current.setFirst([{ name: frame.name, file: frame }]);
    });
    act(() => rendered.result.current.workspace.onPrepared(prepared));
    const before = rendered.result.current.workspace.readConfiguration();
    expect(before).toMatchObject({
      kind: 'video',
      animate: false,
      first: [],
      last: [],
      fixed: value,
      audio: value,
    });
    const restore = rendered.result.current.workspace.captureDraft();
    rendered.rerender({
      current: {
        ...caps,
        text: false,
        generateAudio: !caps.generateAudio,
        cameraFixed: !caps.cameraFixed,
      },
    });
    expect(rendered.result.current.workspace.readConfiguration()).toEqual(before);
    act(() => rendered.result.current.workspace.onReset());
    act(restore);
    expect(rendered.result.current.workspace.readConfiguration()).toEqual(before);
    expect(rendered.result.current.capabilities?.text).toBe(false);
  },
);

test('image reference files and an unselected aspect survive capability removal, undo and an in-memory return', () => {
  const recipe = {
    operation: 'image.edit' as const,
    prompt: 'Exact edit',
    settings: { resolution: '1K' },
    references: [{ id: 'ref', role: 'reference' as const, media: 'media' }],
  };
  const prepared: PreparedShowcase = {
    recipe,
    files: [frame],
    capabilities: image,
    rates: [],
    source: {
      modelDocumentId: 'document',
      modelVersionId: 'version',
      showcaseId: 'showcase',
      recipeHash: 'hash',
      applyId: 'apply',
      modified: false,
    },
  };
  const rendered = renderHook(
    ({ caps }) => useImageConfiguration(model, null, { capabilities: caps }),
    { initialProps: { caps: image } },
  );
  act(() => rendered.result.current.workspace.onPrepared(prepared));
  const before = rendered.result.current.workspace.readConfiguration();
  expect(before).toMatchObject({
    kind: 'image',
    editing: true,
    aspect: null,
    slots: [{ name: 'original-first.png', file: frame }],
  });
  const restore = rendered.result.current.workspace.captureDraft();
  rendered.rerender({ caps: { ...image, references: 0 } });
  act(() => rendered.result.current.workspace.onReset());
  act(restore);
  expect(rendered.result.current.workspace.readConfiguration()).toEqual(before);
  expect(rendered.result.current.capabilities?.references).toBe(0);
  const memory = createContinuationMemory();
  const draft = {
    model,
    prompt: recipe.prompt,
    configuration: rendered.result.current.workspace.readConfiguration(),
  };
  const nonce = memory.begin(draft, null, 'login') ?? '';
  const returned = memory.restore(nonce, model, { id: '42', issuer: 'https://core.example' });
  expect(returned?.configuration).toEqual(before);
  if (returned?.configuration.kind !== 'image') throw new Error('Missing image return');
  expect(returned.configuration.slots[0].file).toBe(frame);
});
test.each([true, false, undefined])(
  'video frame roles and boolean %s survive undo and a retained return while refreshed capability stays current',
  (value) => {
    const last = new File(['last'], 'original-last.png', { type: 'image/png' });
    const caps = { ...video, generateAudio: value !== undefined, supportsLastFrame: true };
    const recipe = {
      operation: 'video.image-to-video' as const,
      prompt: 'Exact frames',
      settings: {
        resolution: '720p',
        durationSeconds: 5,
        ...(value !== undefined && { generateAudio: value }),
      },
      references: [
        { id: 'first', role: 'first_frame' as const, media: 'first-media' },
        { id: 'last', role: 'last_frame' as const, media: 'last-media' },
      ],
    };
    const prepared: PreparedShowcase = {
      recipe,
      files: [frame, last],
      capabilities: caps,
      rates: [],
      source: {
        modelDocumentId: 'document',
        modelVersionId: 'version',
        showcaseId: 'showcase',
        recipeHash: 'hash',
        applyId: 'apply',
        modified: false,
      },
    };
    const rendered = renderHook(
      ({ current }) => useVideoConfiguration(model, null, { capabilities: current }),
      { initialProps: { current: caps } },
    );
    act(() => rendered.result.current.workspace.onPrepared(prepared));
    const before = rendered.result.current.workspace.readConfiguration();
    expect(before).toMatchObject({
      kind: 'video',
      animate: true,
      fixed: undefined,
      audio: value,
      first: [{ file: frame }],
      last: [{ file: last }],
    });
    const restore = rendered.result.current.workspace.captureDraft();
    rendered.rerender({
      current: {
        ...caps,
        references: 0,
        generateAudio: !caps.generateAudio,
        supportsLastFrame: false,
      },
    });
    act(() => rendered.result.current.workspace.onReset());
    act(restore);
    const retained = rendered.result.current.workspace.readConfiguration();
    expect(retained).toEqual(before);
    expect(rendered.result.current.capabilities?.references).toBe(0);
    const memory = createContinuationMemory();
    const owner = { id: '42', issuer: 'https://core.example' };
    const nonce =
      memory.begin({ model, prompt: recipe.prompt, configuration: retained }, owner, 'billing') ??
      '';
    const returned = memory.restore(nonce, model, owner);
    expect(returned?.configuration).toEqual(before);
    if (returned?.configuration.kind !== 'video') throw new Error('Missing video return');
    expect(returned.configuration.first[0].file).toBe(frame);
    expect(returned.configuration.last[0].file).toBe(last);
  },
);
