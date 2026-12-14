'use client';

import { useContext, useMemo, useState } from 'react';
import { useTranslations } from '../../lib/i18n';
import { PlaygroundScope, type PlaygroundAccess } from './access';
import {
  operations,
  type ImageCapabilities,
  type PlaygroundPresentation,
  type PlaygroundMediaProps,
} from './contract';
import { Choice, ReferenceField, Settings } from './fields';
import type { ReferenceSlot } from './reference-field';
import { CreationStyle } from './creation-style';
import { useWorkspaceLabels } from './workspace-labels';
import { CreationOperation, ImageModes } from './creation-operation';
import { useImageConfiguration } from './use-image-configuration';
import { imageSelection, imagePreset, imagePresetDraft } from './image-draft';
import { ImageExportFields, ImageExportProvider } from './image-export';
import { MediaWorkspace } from './media-workspace';
import { estimateMediaCost } from './price';
import { settingValues } from './settings-values';

type Props = PlaygroundMediaProps & PlaygroundPresentation & { capabilities?: ImageCapabilities };

export function ImagePlayground(props: Props) {
  const creation = useContext(CreationStyle) || props.presentation === 'creation';
  const preview =
    !creation && props.model.referenceVisual?.kind === 'image'
      ? props.model.referenceVisual
      : undefined;
  return (
    <CreationStyle value={creation}>
      <ImageExportProvider>
        <PlaygroundScope modelId={props.model.id}>
          {(access) =>
            !creation && props.model.referenceDraft?.kind === 'image' ? (
              <ImageDraft {...props} access={access} modes={props.model.referenceDraft} />
            ) : (
              <ImageGenerator
                {...props}
                capabilities={props.capabilities ?? preview}
                access={access}
              />
            )
          }
        </PlaygroundScope>
      </ImageExportProvider>
    </CreationStyle>
  );
}

function UnavailableImageField({
  name,
  options,
}: {
  name: 'aspectRatio' | 'resolution';
  options: string[];
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  return (
    <div
      aria-disabled="true"
      role="group"
      aria-label={t(name)}
      title={labels('unsupported')}
      className={
        name === 'aspectRatio'
          ? 'col-span-full grid gap-1.5 text-xs text-on-surface-variant'
          : 'grid gap-1.5 text-xs text-on-surface-variant max-sm:col-span-full'
      }
    >
      <span className="font-semibold">{t(name)}</span>
      <div className="flex gap-2">
        {options.map((value) => (
          <button
            type="button"
            disabled
            key={value}
            className="min-h-8 flex-1 cursor-not-allowed rounded-full bg-surface-container px-1 font-medium"
          >
            {value}
          </button>
        ))}
      </div>
    </div>
  );
}
const emptyFiles: File[] = [];
const emptySlots: ReferenceSlot[] = [];
function ImageDraft({
  modes,
  access,
  ...props
}: Props & {
  modes: Extract<Props['model']['referenceDraft'], { kind: 'image' }>;
  access: PlaygroundAccess;
}) {
  const [editing, setEditing] = useState(!modes.generate);
  const [files, setFiles] = useState<File[]>([]);
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  return (
    <MediaWorkspace
      {...props}
      access={access}
      kind="image"
      mode={
        <ImageModes
          generate={modes.generate}
          edit={modes.edit}
          selected={editing}
          onChange={setEditing}
        />
      }
      controls={
        <>
          <ReferenceField
            imageDrop
            canSelect={modes.edit}
            label={t('referenceImages')}
            files={editing ? files : emptyFiles}
            maximum={modes.edit ? 1 : 0}
            onChange={(next) => {
              setFiles(next);
              if (next.length > 0) setEditing(true);
            }}
          />
          <Settings>
            <UnavailableImageField name="aspectRatio" options={['1:1', '16:9', '9:16', '4:3']} />
            {modes.maximum ? (
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-surface-low px-4 py-3 text-xs font-semibold">
                <span>{labels('maxResolution')}</span>
                <span>{modes.maximum}</span>
              </div>
            ) : (
              <UnavailableImageField name="resolution" options={['1K', '2K', '4K']} />
            )}
            <ImageExportFields />
          </Settings>
        </>
      }
      options={() => ({
        operation: editing ? operations.edit : operations.image,
        files: editing ? files : [],
        fields: {},
      })}
      onReset={() => {
        setFiles([]);
        setEditing(!modes.generate);
      }}
    />
  );
}

function ImageGenerator({
  capabilities: initialCapabilities,
  access,
  rates: initialRates,
  ...props
}: Props & { access: PlaygroundAccess }) {
  const creation = useContext(CreationStyle);
  const configuration = useImageConfiguration(props.model, access.identity, {
    capabilities: initialCapabilities,
    rates: initialRates,
  });
  const {
    capabilities,
    rates,
    draft,
    update,
    slots,
    setSlots,
    editing,
    setEditing,
    referenceChange,
  } = configuration;
  const files = useMemo(() => slots.flatMap(({ file }) => (file ? [file] : [])), [slots]);
  const [referencesPending, setReferencesPending] = useState(false);
  const { specs, spec, ratio, edit, supported } = imageSelection(capabilities, {
    ...draft,
    editing,
  });
  return (
    <MediaWorkspace
      {...props}
      access={access}
      kind="image"
      capabilities={capabilities}
      {...configuration.workspace}
      maxLength={capabilities?.maxPrompt}
      minLength={capabilities?.minPrompt}
      priceMicro={spec && rates ? estimateMediaCost(rates, spec) : undefined}
      configurationUnavailable={Boolean(capabilities && !supported)}
      canGenerate={
        canGenerateImage({ spec, ratio, edit, files }) &&
        validImageReferences({ capabilities, slots, pending: referencesPending, edit })
      }
      onReferenceChange={referenceChange}
      onUseImage={
        capabilities?.references && slots.length < capabilities.references
          ? (file) => {
              setEditing(true);
              setSlots((previous) =>
                previous.length < capabilities.references
                  ? [...previous, { name: file.name, file }]
                  : previous,
              );
            }
          : undefined
      }
      onExample={({ settings }) => {
        const preset = imagePreset(settingValues(settings), specs, spec);
        update(imagePresetDraft(preset, specs, ratio));
        return preset.skipped;
      }}
      options={
        spec
          ? () => ({
              operation: edit ? operations.edit : operations.image,
              files: edit ? files : [],
              fields: { resolution: spec.resolution, aspectRatio: ratio },
            })
          : undefined
      }
      mode={
        <CreationOperation
          creation={creation}
          capabilities={capabilities}
          selected={edit}
          onChange={setEditing}
        />
      }
      controls={
        capabilities && (
          <ImageControls
            creation={creation}
            capabilities={capabilities}
            spec={spec ?? { resolution: '', aspectRatios: [] }}
            ratio={ratio}
            files={files}
            edit={edit}
            slots={slots}
            onSlots={(next) => {
              if (!edit && next.length > 0) setEditing(true);
              setSlots(next);
            }}
            onPending={setReferencesPending}
            onResolution={(value) => {
              const next = specs.find((entry) => entry.resolution === value);
              update({
                resolution: value,
                aspect: ratio && next?.aspectRatios.includes(ratio) ? ratio : null,
              });
            }}
            onAspect={(value) => update({ aspect: value || null })}
          />
        )
      }
    />
  );
}

function validImageReferences({
  capabilities,
  slots,
  pending,
  edit,
}: {
  capabilities?: ImageCapabilities;
  slots: ReferenceSlot[];
  pending: boolean;
  edit: boolean;
}) {
  return (
    !pending &&
    (!edit ||
      (slots.length <= (capabilities?.references ?? 0) && slots.every(({ file }) => Boolean(file))))
  );
}

function canGenerateImage({
  spec,
  ratio,
  edit,
  files,
}: {
  spec?: ImageSpec;
  ratio?: string;
  edit: boolean;
  files: File[];
}) {
  return Boolean(spec && ratio && (!edit || files.length > 0));
}

type ImageSpec = ImageCapabilities['specifications'][number];

function ImageControls({
  creation,
  capabilities,
  spec,
  ratio,
  edit,
  files,
  slots,
  onSlots,
  onPending,
  onResolution,
  onAspect,
}: {
  creation: boolean;
  capabilities: ImageCapabilities;
  spec: ImageSpec;
  ratio: string | undefined;
  edit: boolean;
  files: File[];
  slots: ReferenceSlot[];
  onSlots: (slots: ReferenceSlot[]) => void;
  onPending: (pending: boolean) => void;
  onResolution: (value: string) => void;
  onAspect: (value: string) => void;
}) {
  const t = useTranslations('playground');
  return (
    <>
      {(edit || !creation || (capabilities.text && capabilities.references > 0)) && (
        <ReferenceField
          imageDrop
          canSelect={capabilities.references > 0}
          label={t('referenceImages')}
          files={edit ? files : emptyFiles}
          onChange={(selected) => onSlots(selected.map((file) => ({ name: file.name, file })))}
          slots={edit ? slots : emptySlots}
          onSlotsChange={onSlots}
          onPendingChange={onPending}
          maxBytes={capabilities.referenceMaxBytes}
          maxDimension={capabilities.referenceMaxDimension}
          maximum={capabilities.references}
          help={edit && files.length === 0 ? t('needsImage') : undefined}
        />
      )}
      <Settings>
        <div className="col-span-2">
          <Choice
            key={spec.resolution}
            label={t('aspectRatio')}
            disabled={!spec.resolution}
            variant={creation ? 'dropdown' : 'ratios'}
            value={ratio ?? ''}
            onChange={onAspect}
            options={spec.aspectRatios.map((value) => ({
              value,
              label: value === 'auto' ? t('auto') : value,
            }))}
          />
        </div>
        <div className={creation ? 'min-w-0' : 'min-w-0 max-sm:col-span-2'}>
          <Choice
            label={t('resolution')}
            variant="pills"
            value={spec.resolution}
            onChange={onResolution}
            options={[
              ...(!spec.resolution ? [{ value: '', label: t('resolution') }] : []),
              ...capabilities.specifications.map((entry) => ({ value: entry.resolution })),
            ]}
          />
        </div>
        <ImageExportFields />
      </Settings>
    </>
  );
}
