'use client';

import { useMemo } from 'react';
import { useLocale, useTranslations } from '../../lib/i18n';
import { formatMicroCredits, isDecimalInteger } from '../../lib/credits';
import type { PlaygroundAccess } from './access';
import type { PlaygroundValue } from '../model-content';
import {
  settingLabels,
  type SettingField,
  type MediaKind,
  type PlaygroundMediaProps,
  type PlaygroundExample,
} from './contract';
import type { MediaOptions, useMediaRequest } from './media-request';
import type { RestoredGeneration } from './audio-history-detail';
import type { MediaWorkspaceProps } from './media-workspace';

export function mediaNotice(
  state: { presetSkipped: boolean; recovered: boolean },
  t: ReturnType<typeof useTranslations<'playground'>>,
) {
  return state.presetSkipped ? t('presetSkipped') : state.recovered && t('rechecked');
}

export function invalidMediaPrompt(
  prompt: string,
  limits: { minLength: number; maxLength: number },
) {
  return (
    Array.from(prompt).length > limits.maxLength ||
    (Boolean(prompt.trim()) && Array.from(prompt).length < limits.minLength)
  );
}
export function applyMediaPreset(
  { generation, example }: { generation: RestoredGeneration; example: PlaygroundExample },
  handlers: Pick<
    MediaWorkspaceProps,
    'options' | 'onHistoryReuse' | 'onExample' | 'onReferenceChange'
  >,
) {
  if (handlers.options)
    return handlers.onHistoryReuse
      ? Boolean(handlers.onHistoryReuse(generation, example))
      : (handlers.onExample?.(example) ?? Object.keys(example.settings ?? {}).length > 0);
  handlers.onHistoryReuse?.(generation, example);
  for (const [name, value] of Object.entries(example.settings ?? {}))
    handlers.onReferenceChange?.(name, value);
  return false;
}

export function useMediaPrice(priceMicro: string | undefined) {
  const prices = useTranslations('mediaStudio');
  const locale = useLocale();
  return isDecimalInteger(priceMicro)
    ? prices('credits', {
        amount: formatMicroCredits(priceMicro, locale, { trimTrailingZeros: true }),
      })
    : null;
}
export function useHistoryScope(
  model: PlaygroundMediaProps['model'],
  kind: MediaKind,
  identity: PlaygroundAccess['identity'],
) {
  const ownerId = identity?.id;
  const issuer = identity?.issuer;
  const scope = useMemo(
    () =>
      ownerId && issuer
        ? {
            locale: model.locale,
            modelSlug: model.slug,
            expectedModelId: model.id,
            kind,
            identity: { id: ownerId, issuer },
          }
        : null,
    [model.locale, model.slug, model.id, kind, ownerId, issuer],
  );
  return scope;
}
export function restoredExample(generation: RestoredGeneration): PlaygroundExample | null {
  const { input } = generation.detail;
  if (!input) return null;
  const settings: Record<string, PlaygroundValue> = {};
  for (const [name, value] of Object.entries(input.settings))
    if (value !== null) settings[name] = value;
  return { key: generation.detail.id, title: '', prompt: input.prompt, settings };
}

export function canSubmitGeneration({
  prompt,
  promptRequired,
  access,
  canGenerate,
  hasVideo,
  unavailable = false,
  configurationUnavailable = false,
}: {
  prompt: string;
  promptRequired: boolean;
  access: PlaygroundAccess;
  canGenerate: boolean;
  hasVideo: boolean;
  unavailable?: boolean;
  configurationUnavailable?: boolean;
}) {
  return (
    !unavailable &&
    !configurationUnavailable &&
    !hasVideo &&
    (!promptRequired || Boolean(prompt.trim())) &&
    !access.restoring &&
    (access.identity === null || canGenerate)
  );
}

export function trialError(
  code: ReturnType<typeof useMediaRequest>['error'] | 'unknown',
  {
    studio,
    t,
    field,
  }: {
    studio: ReturnType<typeof useTranslations<'studio'>>;
    field?: SettingField;
    t: ReturnType<typeof useTranslations<'playground'>>;
  },
) {
  if (code === 'invalid' && field) return t('invalidSetting', { field: t(settingLabels[field]) });
  return code === 'unavailable'
    ? studio('unavailable')
    : code && t(code === 'unknown' ? 'preflight' : code);
}

export function resumeVideo(
  request: ReturnType<typeof useMediaRequest>,
  identity: PlaygroundAccess['identity'],
) {
  if (identity && (request.hasVideo || request.hasRecovery))
    return () => {
      void request.resume(identity);
    };
  return null;
}

export function fieldFeedback(
  field: SettingField | undefined,
  id: string,
  t: ReturnType<typeof useTranslations<'playground'>>,
) {
  return field ? { label: t(settingLabels[field]), id } : null;
}

export function freezeMediaOptions(options: MediaOptions): MediaOptions {
  return {
    ...options,
    fields: { ...options.fields },
    files: [...(options.files ?? [])],
    referenceRoles: options.referenceRoles && [...options.referenceRoles],
  };
}
