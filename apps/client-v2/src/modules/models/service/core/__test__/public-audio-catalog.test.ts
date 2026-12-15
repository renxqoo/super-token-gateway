import { coreGenerationFixture } from '../../../../playground/testing';
import { expect, test } from 'vitest';
import { parseModelCatalogDetail } from '../read-model-catalog.server';

function source(model: string, groups = ['default'], variants = [{ plugin_key: 'kie' }]) {
  return {
    data: {
      model: {
        model_name: model,
        generation_capabilities: coreGenerationFixture(model),
        enable_groups: groups,
        supported_endpoint_types: [],
        pricing: { billing_plugin_variants: variants },
        private_data: 'must-not-project',
      },
    },
  };
}

test('generic KIE music remains available without a standard endpoint and exposes only audio capabilities', () => {
  const detail = parseModelCatalogDetail(source('ai-music-api/generate'));
  expect(detail.available).toBe(true);
  expect(detail.audioCapabilities).toMatchObject({ operations: ['music'] });
  expect(detail.supportsSpeech).toBeUndefined();
  expect(JSON.stringify(detail)).not.toContain('must-not-project');
});

test('known KIE speech is available through the actual plugin and exposes its allowed voices', () => {
  const detail = parseModelCatalogDetail(source('google/gemini-3-8-flash-tts'));
  expect(detail.available).toBe(true);
  expect(detail.supportsSpeech).toBe(true);
  expect(detail.audioCapabilities).toMatchObject({
    operations: ['speech'],
    speechProtocol: 'task',
  });
  expect(detail.audioCapabilities?.voices).toContain('Fola');
});

test.each([
  source('ai-music-api/generate', []),
  {
    data: {
      ...source('ai-music-api/generate').data,
      model: { ...source('ai-music-api/generate').data.model, generation_capabilities: undefined },
    },
  },
  source('unrecognized-suno'),
])('an unconfigured or unrecognized audio adapter is not made available', (value) => {
  const detail = parseModelCatalogDetail(value);
  expect(detail.available).toBe(false);
  expect(detail.audioCapabilities).toBeUndefined();
});

test('standard audio transcription requires real catalog endpoint metadata and preserves its operation', () => {
  const value = source('whisper-1');
  const detail = parseModelCatalogDetail({
    data: {
      ...value.data,
      model: {
        ...value.data.model,
        supported_endpoint_types: ['transcribe'],
        generation_capabilities: {
          version: 1,
          audio: { operations: ['transcribe'], maxPrompt: 65536 },
        },
      },
      supported_endpoint: { transcribe: { path: '/v1/audio/transcriptions', method: 'POST' } },
    },
  });
  expect(detail.available).toBe(true);
  expect(detail.audioCapabilities).toMatchObject({ operations: ['transcribe'] });
});

test.each([
  ['seedream/4.5-edit', 14],
  ['gpt-image-2-image-to-image', 16],
])('published image references retain the actual %s maximum', (model, maximum) => {
  const value = source(model);
  const detail = parseModelCatalogDetail({
    data: {
      ...value.data,
      model: { ...value.data.model, supported_endpoint_types: ['image-generation'] },
    },
  });
  expect(detail.mediaGeneration?.references).toBe(maximum);
});
