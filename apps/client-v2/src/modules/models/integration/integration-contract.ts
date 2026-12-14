import { isContentId } from '../../../lib/content/content-id';
import { isRecord, hasControlCharacters } from '../../../lib/validation';
import { safeUrl } from '../../../components/content/rich-text-guards';
import type { PublicIntegrationExamples } from '../../../lib/content/contracts.generated';

const languageNames: Record<string, string> = {
  curl: 'cURL',
  python: 'Python',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  go: 'Go',
  java: 'Java',
  php: 'PHP',
};

export function integrationLanguageName(example: PublicIntegrationExamples['examples'][number]) {
  return languageNames[example.key] ?? example.language;
}

export interface RequestExample {
  id: string;
  title: string;
  description: string;
  flowKey: string;
  recipeKeys: string[];
}

function exampleId(value: unknown) {
  if (!isContentId(value)) throw new Error('Invalid request example id');
  return value;
}
export function parseRequestExamples(value: unknown): RequestExample[] {
  if (!Array.isArray(value) || value.length > 800) throw new Error('Invalid request examples');
  const examples = value.map((item: unknown) => {
    const row = object(item);
    const flowKey = string(row.flowKey);
    const recipeKeys = strings(row.recipeKeys, 3);
    if (
      !recipeKeys.includes('core.http') ||
      recipeKeys.some(
        (key) =>
          key !== 'core.http' &&
          (flowKey !== 'chat.json' || !['core.responses', 'core.anthropic'].includes(key)),
      )
    )
      throw new Error('Invalid request format');
    return {
      id: exampleId(row.id),
      title: string(row.title, 256),
      description: string(row.description ?? '', 2000, true),
      flowKey,
      recipeKeys,
    };
  });
  if (new Set(examples.map((row) => row.id)).size !== examples.length)
    throw new Error('Duplicate request example');
  return examples;
}
function matchesProfile(flow: string, profile: string) {
  if (flow === 'audio.transcribe') return profile === 'core.transcriptions';
  if (flow === 'audio.speech') return profile === 'core.speech';
  if (flow.startsWith('chat.')) return profile === 'core.chat';
  return ['image', 'video', 'music'].some(
    (kind) => flow.startsWith(`${kind}.`) && profile === `core.${kind}-tasks`,
  );
}
export function matchesRequestExample(
  examples: RequestExample[],
  selection: PublicIntegrationExamples,
) {
  return (
    matchesProfile(selection.flowKey, selection.profileKey) &&
    examples.some(
      (row) =>
        row.id === selection.exampleId &&
        row.flowKey === selection.flowKey &&
        row.recipeKeys.includes(selection.recipeKey),
    )
  );
}
export function parseIntegrationExamples(value: unknown): PublicIntegrationExamples {
  const source = object(value);
  if (!Array.isArray(source.examples) || source.examples.length === 0 || source.examples.length > 7)
    throw new Error('Invalid examples');
  const examples = source.examples.map((entry: unknown) => {
    const example = object(entry);
    const key = string(example.key);
    if (!Object.hasOwn(languageNames, key)) throw new Error('Invalid renderer');
    return {
      key,
      language: string(example.language, 100),
      code: string(example.code, 262144),
      requirements: strings(example.requirements, 20, 2000),
    };
  });
  if (new Set(examples.map((example) => example.key)).size !== examples.length)
    throw new Error('Duplicate renderer');
  return {
    modelId: string(source.modelId, 200),
    exampleId: exampleId(source.exampleId),
    profileKey: string(source.profileKey),
    recipeKey: string(source.recipeKey),
    flowKey: string(source.flowKey),
    examples,
    agentInstructions: string(source.agentInstructions, 262144),
    documentationUrl: source.documentationUrl === null ? null : safeUrl(source.documentationUrl),
  };
}

function object(value: unknown) {
  if (!isRecord(value)) throw new Error('Invalid integration object');
  return value;
}
function string(value: unknown, maximum = 120, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > maximum)
    throw new Error('Invalid integration text');
  return value;
}
function strings(value: unknown, maximum: number, length = 120) {
  if (!Array.isArray(value) || value.length > maximum)
    throw new Error('Invalid integration choices');
  const values = value.map((entry: unknown) => string(entry, length));
  if (new Set(values).size !== values.length) throw new Error('Duplicate integration choice');
  return values;
}

export function normalizeIntegrationSelection(value: unknown): Record<string, string> {
  const source = object(value);
  const result: Record<string, string> = {};
  for (const [key, selected] of Object.entries(source)) {
    if (
      !['exampleId', 'recipeKey'].includes(key) ||
      typeof selected !== 'string' ||
      (key === 'exampleId' && !isContentId(selected)) ||
      !selected.trim() ||
      selected.length > 120 ||
      hasControlCharacters(selected)
    )
      throw new Error('Invalid integration selection');
    result[key] = selected;
  }
  return result;
}
