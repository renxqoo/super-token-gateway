import { realRecord, realString } from './content-http';

export interface NativeDocumentation {
  modelId: string;
  variants: { key: string; label: string }[];
  examples: {
    title: string;
    variantKey?: string;
    prompt: string;
    settings: Record<string, unknown>;
  }[];
  playground: { fields: { name: string; type: string; required: boolean }[] };
}
export function nativeReference(
  model: Record<string, unknown>,
  origin: string,
): NativeDocumentation | null {
  if (model.parameterReference === null) return null;
  const source = realRecord(model.parameterReference);
  if (!Array.isArray(source.fields) || !Array.isArray(source.scenarios))
    throw new Error('The real CMS parameterReference must contain native fields and scenarios');
  const media = realRecord(model.media);
  const fields = source.fields.map((entry) => {
    const field = realRecord(entry);
    return {
      name: realString(field.name, 'parameter name'),
      type: realString(field.type, 'parameter type'),
      required: field.required === true,
    };
  });
  const scenarios = source.scenarios.map((entry) => {
    const scenario = realRecord(entry);
    return {
      key: realString(scenario.key, 'scenario key'),
      title: realString(scenario.title, 'scenario title'),
      values: boundInputs(realRecord(scenario.values), media, {
        path: `parameterReference.scenarios.${realString(scenario.id, 'scenario row ID')}.values`,
        origin,
      }),
    };
  });
  const examples = scenarios.map((scenario) => ({
    title: scenario.title,
    variantKey: scenario.key,
    prompt: typeof scenario.values.prompt === 'string' ? scenario.values.prompt : '',
    settings: scenario.values,
  }));
  return {
    modelId: realString(model.modelId, 'business model ID'),
    variants: scenarios.map((scenario) => ({ key: scenario.key, label: scenario.title })),
    examples,
    playground: { fields },
  };
}
function boundInputs(
  value: Record<string, unknown>,
  media: Record<string, unknown>,
  { path, origin }: { path: string; origin: string },
) {
  return Object.fromEntries(
    Object.entries(value).map(([key, input]) => {
      const binding = media[`${path}.${key}`];
      if (binding === undefined) return [key, input];
      const asset = realRecord(binding);
      const id = realString(asset.bindingId, 'media binding ID');
      const url = realString(asset.url, 'media URL');
      if (url !== `/v1/public/media/${id}`)
        throw new Error('A real reference input must use its exact public media binding');
      return [key, new URL(url, origin).href];
    }),
  );
}
