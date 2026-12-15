import { expect, test } from 'vitest';
import { nativeReference } from '../../../e2e/real/native-reference';

test('a bound native scenario input resolves only the precise stable row sourcePath', () => {
  const bindingId = '10000000-0000-4000-8000-000000000001';
  const scenarioId = '10000000-0000-4000-8000-000000000002';
  const native = {
    modelId: 'real/model',
    parameterReference: {
      fields: [{ name: 'image_url', type: 'url', required: true }],
      scenarios: [{ id: scenarioId, key: 'study', title: 'Study', values: { image_url: null } }],
    },
    media: {
      [`parameterReference.scenarios.${scenarioId}.values.image_url`]: {
        bindingId,
        url: `/v1/public/media/${bindingId}`,
      },
    },
  };
  expect(nativeReference(native, 'http://127.0.0.1:4192')?.examples[0].settings.image_url).toBe(
    `http://127.0.0.1:4192/v1/public/media/${bindingId}`,
  );
  const unbound = {
    ...native,
    media: {
      'parameterReference.scenarios.0.values.image_url': {
        bindingId,
        url: `/v1/public/media/${bindingId}`,
      },
    },
  };
  expect(
    nativeReference(unbound, 'http://127.0.0.1:4192')?.examples[0].settings.image_url,
  ).toBeNull();
});
