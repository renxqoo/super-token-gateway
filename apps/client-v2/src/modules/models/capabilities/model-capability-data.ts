import {
  Activity,
  AudioLines,
  Box,
  Brain,
  Braces,
  Code,
  Image,
  ImagePlus,
  Pencil,
  Layers,
  ListOrdered,
  MessagesSquare,
  Mic,
  Music,
  Text,
  Video,
  Wrench,
  Eye,
  ChartScatter,
  type LucideIcon,
} from 'lucide-react';
import {
  PUBLISHED_MODEL_CAPABILITIES,
  PUBLISHED_MODEL_MODALITIES,
  PUBLISHED_MODEL_TASKS,
} from '../published-model-contract';

export interface ModelCapabilityFacts {
  tasks?: readonly string[];
  inputModalities?: readonly string[];
  outputModalities?: readonly string[];
  capabilities?: readonly string[];
}

export type ModelCapabilityScope = 'tasks' | 'input' | 'output' | 'features';

export const modelCapabilityScopeLabels = {
  tasks: 'publishedFilters.task',
  input: 'input',
  output: 'output',
  features: 'publishedFilters.capability',
} satisfies Record<ModelCapabilityScope, string>;

interface CapabilityMetadata {
  icon: LucideIcon;
  label: string;
}

const tasks = {
  chat: { icon: MessagesSquare, label: 'catalog.publishedTasks.chat' },
  reasoning: { icon: Brain, label: 'catalog.publishedTasks.reasoning' },
  coding: { icon: Code, label: 'catalog.publishedTasks.coding' },
  'image-generation': { icon: ImagePlus, label: 'catalog.publishedTasks.image-generation' },
  'image-editing': { icon: Pencil, label: 'catalog.publishedTasks.image-editing' },
  'video-generation': { icon: Video, label: 'catalog.publishedTasks.video-generation' },
  'speech-recognition': { icon: Mic, label: 'catalog.publishedTasks.speech-recognition' },
  'speech-generation': { icon: AudioLines, label: 'catalog.publishedTasks.speech-generation' },
  'music-generation': { icon: Music, label: 'catalog.publishedModalities.audio' },
  embedding: { icon: ChartScatter, label: 'catalog.publishedTasks.embedding' },
  reranking: { icon: ListOrdered, label: 'catalog.publishedTasks.reranking' },
} satisfies Record<(typeof PUBLISHED_MODEL_TASKS)[number], CapabilityMetadata>;

const modalities = {
  text: { icon: Text, label: 'catalog.publishedModalities.text' },
  image: { icon: Image, label: 'catalog.publishedModalities.image' },
  audio: { icon: AudioLines, label: 'catalog.publishedModalities.audio' },
  video: { icon: Video, label: 'catalog.publishedModalities.video' },
  vector: { icon: ChartScatter, label: 'catalog.publishedModalities.vector' },
} satisfies Record<(typeof PUBLISHED_MODEL_MODALITIES)[number] | 'vector', CapabilityMetadata>;

const features = {
  streaming: { icon: Activity, label: 'catalog.publishedCapabilities.streaming' },
  'tool-use': { icon: Wrench, label: 'catalog.publishedCapabilities.tool-use' },
  'structured-output': { icon: Braces, label: 'catalog.publishedCapabilities.structured-output' },
  'prompt-caching': { icon: Layers, label: 'catalog.publishedCapabilities.prompt-caching' },
  'local-deployment': { icon: Box, label: 'catalog.publishedCapabilities.local-deployment' },
} satisfies Record<(typeof PUBLISHED_MODEL_CAPABILITIES)[number], CapabilityMetadata>;

interface CapabilityDefinition extends CapabilityMetadata {
  id: string;
  field: keyof ModelCapabilityFacts;
  value: string;
  scope: ModelCapabilityScope;
  group: 'input' | 'output' | 'features';
}

const definitions: CapabilityDefinition[] = [
  ...[...PUBLISHED_MODEL_MODALITIES, 'vector' as const].map((value) => ({
    ...modalities[value],
    id: `output:${value}`,
    field: 'outputModalities' as const,
    value,
    scope: 'output' as const,
    group: 'output' as const,
  })),
  ...PUBLISHED_MODEL_MODALITIES.map((value) => ({
    ...modalities[value],
    icon: value === 'image' ? Eye : modalities[value].icon,
    id: `input:${value}`,
    field: 'inputModalities' as const,
    value,
    scope: 'input' as const,
    group: 'input' as const,
  })),
  ...PUBLISHED_MODEL_TASKS.map((value) => ({
    ...tasks[value],
    id: `tasks:${value}`,
    field: 'tasks' as const,
    value,
    scope: 'tasks' as const,
    group:
      value === 'reasoning' || value === 'coding' ? ('features' as const) : ('output' as const),
  })),
  ...PUBLISHED_MODEL_CAPABILITIES.map((value) => ({
    ...features[value],
    id: `features:${value}`,
    field: 'capabilities' as const,
    value,
    scope: 'features' as const,
    group: 'features' as const,
  })),
];

export function getModelCapabilities(model: ModelCapabilityFacts, scope?: ModelCapabilityScope) {
  return definitions
    .filter((entry) => scope === undefined || entry.scope === scope)
    .map((entry) => ({ ...entry, published: model[entry.field]?.includes(entry.value) ?? false }));
}

export function summarizeModelCapabilities(entries: ReturnType<typeof getModelCapabilities>) {
  const groups = new Map<LucideIcon, typeof entries>();
  for (const entry of entries) {
    if (!entry.published) continue;
    const group = groups.get(entry.icon);
    if (group) group.push(entry);
    else groups.set(entry.icon, [entry]);
  }
  return [...groups.values()].map((items) => ({ icon: items[0].icon, entries: items }));
}
