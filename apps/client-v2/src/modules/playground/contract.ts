import type { CorePricingRow, ModelShowcase } from '../models';
import type { ReactNode } from 'react';
import type { ModelExample, PlaygroundField, PlaygroundValue } from '../model-content';

export const playgroundPath = '/api/playground';
export const chatPath = '/pg/chat/completions';
export const coreErrorSourceHeader = 'X-OneAster-Playground-Error-Source';
export const recoveryStatusHeader = 'X-OneAster-Recovery-Status';
export const coreChatStreamError = 'playground_core_error';
export const videoTaskId = /^[A-Za-z0-9_-]{1,256}$/;
export const referenceLimit = 8 * 1024 * 1024;
export const maxMediaBytes = 128 * 1024 * 1024;
export const maxText = 65_536;
export const maxChatRequestBytes = 256 * 1024;
export const defaultMaxOutputTokens = 4096;
export const maxChatOutputTokens = 1_073_741_823;
export const operations = {
  chat: 'text.chat',
  image: 'image.generate',
  edit: 'image.edit',
  video: 'video.text-to-video',
  animate: 'video.image-to-video',
  speech: 'audio.speech',
  music: 'audio.music',
  transcribe: 'audio.transcribe',
  translate: 'audio.translate',
} as const;
export type PlaygroundOperation = (typeof operations)[keyof typeof operations];
export const settingLabels = {
  systemPrompt: 'systemPrompt',
  maxOutputTokens: 'maxOutputTokens',
  reasoningEffort: 'reasoningEffort',
  temperature: 'temperature',
  resolution: 'resolution',
  aspectRatio: 'aspectRatio',
  durationSeconds: 'duration',
  cameraFixed: 'camera',
  generateAudio: 'generateAudio',
  voice: 'voice',
  instructions: 'style',
  language: 'language',
  style: 'musicStyle',
  lyrics: 'musicLyrics',
  title: 'musicTitle',
  musicVersion: 'musicVersion',
  customMode: 'customMode',
  instrumental: 'instrumental',
} as const;
export type SettingField = keyof typeof settingLabels;

export function isSettingField(value: unknown): value is SettingField {
  return typeof value === 'string' && Object.hasOwn(settingLabels, value);
}
export const acceptedMedia = {
  image: ['image/png', 'image/jpeg', 'image/webp'],
  video: ['video/mp4'],
  audio: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/aac'],
} as const;

export type MediaKind = keyof typeof acceptedMedia;

export interface PlaygroundModel {
  id: string;
  slug: string;
  locale: string;
  name: string;
  documentId?: string;
  versionId?: string;
  logo?: string;
  contextWindowTokens?: number | null;
  availability?: 'unavailable' | 'unknown';
  referenceFields?: readonly PlaygroundField[];
  referenceVisual?: VisualCapabilities;
  referenceDraft?:
    | { kind: 'audio'; operations: AudioCapabilities['operations'] }
    | { kind: 'image'; generate: boolean; edit: boolean; maximum?: string };
  chatRates?: readonly {
    inputPricePerMillion: string;
    outputPricePerMillion: string;
    contextRange?: CorePricingRow['contextRange'];
  }[];
  supportsTools?: boolean;
  curlExample?: string;
  catalogUnavailable?: boolean;
  referenceVideoSpecifications?: VideoCapabilities['specifications'];
  presets?: readonly PlaygroundExample[];
}

export function draftOnly(model: PlaygroundModel) {
  return Boolean(model.referenceVisual ?? model.referenceDraft);
}

export function submissionTarget(model: PlaygroundModel, operation: PlaygroundOperation) {
  return { locale: model.locale, modelSlug: model.slug, expectedModelId: model.id, operation };
}

export type VisualCapabilities =
  | {
      kind: 'image';
      modelId: string;
      minPrompt: number;
      maxPrompt: number;
      text: boolean;
      references: number;
      referenceMaxBytes?: number;
      referenceMaxDimension?: number;
      specifications: readonly { resolution: string; aspectRatios: readonly string[] }[];
    }
  | {
      kind: 'video';
      modelId: string;
      minPrompt: number;
      maxPrompt: number;
      text: boolean;
      references: number;
      aspectRatios: readonly string[];
      specifications: readonly { resolution: string; durations: readonly number[] }[];
      supportsLastFrame?: boolean | null;
      motionReference?: {
        maxBytes: number;
        maxDimension: number;
        minDuration: number;
        maxDuration: number;
      };
      referenceMaxBytes?: number;
      referenceMaxDimension?: number;
      cameraFixed: boolean;
      generateAudio: boolean;
    };

export type ImageCapabilities = Extract<VisualCapabilities, { kind: 'image' }>;
export type VideoCapabilities = Extract<VisualCapabilities, { kind: 'video' }>;

export interface AudioCapabilities {
  operations: readonly ('speech' | 'music' | 'transcribe' | 'translate')[];
  speechProtocol?: 'standard' | 'task';
  taskPath?: string;
  musicVersions?: readonly string[];
  maxPrompt?: number;
  fieldLimits?: Partial<
    Record<'voice' | 'instructions' | 'language' | 'style' | 'lyrics' | 'title', number>
  >;
  voices?: readonly string[];
}

export interface UploadedReference {
  url: string;
  mime_type: 'image/png' | 'video/mp4';
  duration_seconds?: number;
  size_bytes: number;
  width: number;
  height: number;
  receipt: string;
  proof: string;
  expires_at: number;
  role: 'reference' | 'first_frame' | 'last_frame' | 'motion_reference';
}

export interface PlaygroundExample {
  showcase?: ModelShowcase;
  width?: number | null;
  height?: number | null;
  key: string;
  title: string;
  prompt: string;
  url?: string;
  poster?: string;
  alt?: string;
  description?: string;
  provenance?: ModelExample['provenance'];
  settings?: Record<string, PlaygroundValue>;
}

export interface PlaygroundRate {
  unit: 'million_tokens' | 'image' | 'second';
  priceMicro: string;
  resolution: string | null;
  durations: readonly number[];
  generateAudio: boolean | null;
}

export interface AnimationTarget {
  model: PlaygroundModel;
  capabilities: VideoCapabilities;
}

export interface PlaygroundPresentation {
  animation?: AnimationTarget;
  presentation?: 'detail' | 'creation';
  renderHeader?: (
    locked: boolean,
    topUp?: () => void,
    retain?: () => string | undefined,
  ) => ReactNode;
  renderNavigation?: (locked: boolean) => ReactNode;
}

export interface PlaygroundMediaProps {
  model: PlaygroundModel;
  examples: readonly PlaygroundExample[];
  rates?: readonly PlaygroundRate[];
}

export interface PlaygroundIdentity {
  id: string;
  issuer: string;
}

export function identityHeaders(user: PlaygroundIdentity) {
  return { 'X-OneAster-Owner-ID': user.id, 'X-OneAster-Issuer': user.issuer };
}

export function acceptsMedia(kind: MediaKind, type: string) {
  return (acceptedMedia[kind] as readonly string[]).includes(type);
}
