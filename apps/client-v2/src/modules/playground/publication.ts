import type { PlaygroundField } from '../model-content';
import {
  defaultMaxOutputTokens,
  maxChatOutputTokens,
  operations,
  type PlaygroundOperation,
} from './contract';

export interface PlaygroundPublication {
  modelId: string;
  kind: string;
  inputModalities: readonly string[];
  tasks: readonly string[];
  outputModalities: readonly string[];
  fields: readonly PlaygroundField[];
  maxOutputTokens?: number | null;
  contextWindowTokens?: number | null;
}

export function allowsOperation(
  publication: PlaygroundPublication,
  operation: PlaygroundOperation,
) {
  switch (operation) {
    case operations.chat:
      return publication.kind === 'text';
    case operations.image:
    case operations.edit:
      return publication.kind === 'image';
    case operations.video:
    case operations.animate:
      return publication.kind === 'video';
    case operations.speech:
    case operations.music:
    case operations.transcribe:
    case operations.translate:
      return publication.kind === 'audio';
    default:
      return false;
  }
}

export function speechVoices(publication: PlaygroundPublication) {
  return (
    publication.fields.find((field) => field.name === 'voice' && field.type === 'select')
      ?.options ?? []
  );
}

const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

export function chatSettings(publication: PlaygroundPublication) {
  const standard =
    publication.kind === 'text' &&
    publication.fields.length === 0 &&
    publication.tasks.includes('chat') &&
    publication.inputModalities.includes('text') &&
    publication.outputModalities.includes('text');
  const temperature = publication.fields.find(
    (field) => field.name === 'temperature' && field.type === 'number',
  );
  const reasoning = publication.fields.find(
    (field) => field.name === 'reasoning_effort' && field.type === 'select',
  );
  return {
    maxOutputTokens: Math.min(
      maxChatOutputTokens,
      publication.maxOutputTokens ?? defaultMaxOutputTokens,
    ),
    temperature: temperature ? temperatureRange(temperature) : standardTemperature(standard),
    reasoningEfforts:
      reasoning?.options?.filter(({ value }) => efforts.includes(value)) ??
      standardEfforts(standard && publication.tasks.includes('reasoning')),
  };
}

function standardTemperature(enabled: boolean) {
  return enabled ? { min: 0, max: 1 } : undefined;
}

function standardEfforts(enabled: boolean) {
  return enabled ? ['low', 'medium', 'high'].map((value) => ({ value, label: value })) : [];
}

function temperatureRange(field: PlaygroundField) {
  const min = Math.max(0, field.min ?? 0);
  const max = Math.min(2, field.max ?? 2);
  return min <= max ? { min, max } : undefined;
}
