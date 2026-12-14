'use client';

import { useTranslations } from '../../lib/i18n';
import { operations, type ImageCapabilities, type VideoCapabilities } from './contract';
import { Choice } from './fields';
import { supportsFrameMode } from './video-draft';
import { useWorkspaceLabels } from './workspace-labels';

export function CreationOperation({
  creation,
  capabilities,
  selected,
  requireLast,
  onChange,
}: {
  creation: boolean;
  capabilities?: ImageCapabilities | VideoCapabilities;
  selected: boolean;
  requireLast?: boolean;
  onChange: (value: boolean, requireLast?: boolean) => void;
}) {
  const t = useTranslations('playground');
  const messages = useTranslations();
  if (!capabilities) return null;
  if (!creation && capabilities.kind === 'video')
    return <VideoModes {...{ capabilities, selected, requireLast, onChange }} />;
  if (!creation && capabilities.kind === 'image')
    return (
      <ImageModes
        generate={capabilities.text}
        edit={capabilities.references > 0}
        selected={selected}
        onChange={onChange}
      />
    );
  if (!canChooseOperation(capabilities, selected)) return null;
  const image = capabilities.kind === 'image';
  const base = image ? operations.image : operations.video;
  const reference = image ? operations.edit : operations.animate;
  const active = selected ? reference : base;
  return (
    <Choice
      label={t('operation')}
      variant="segments"
      value={active}
      onChange={(value) => onChange(value === reference)}
      options={[
        { value: base, label: image ? messages('creation.textToImage') : t('textToVideo') },
        {
          value: reference,
          label: image ? messages('creation.imageToImage') : t('imageToVideo'),
        },
      ]}
    />
  );
}

export function ImageModes({
  generate,
  edit,
  selected,
  onChange,
}: {
  generate: boolean;
  edit: boolean;
  selected: boolean;
  onChange: (edit: boolean) => void;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const options = [];
  if (generate || !selected) options.push({ value: operations.image, label: labels('textImage') });
  if (edit || selected) options.push({ value: operations.edit, label: labels('imageImage') });
  return (
    <Choice
      label={t('operation')}
      displayLabel={labels('taskMode')}
      variant="task"
      disabled={options.length === 1}
      value={selected ? operations.edit : operations.image}
      onChange={(value) => onChange(value === operations.edit)}
      options={options}
    />
  );
}

function VideoModes({
  capabilities,
  selected,
  requireLast,
  onChange,
}: {
  capabilities: VideoCapabilities;
  selected: boolean;
  requireLast?: boolean;
  onChange: (value: boolean, requireLast: boolean) => void;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const frames = supportsFrameMode(capabilities);
  if (!frames && !canChooseOperation(capabilities, selected)) return null;
  const options = [];
  if (capabilities.text || !selected)
    options.push({ value: operations.video, label: t('textToVideo') });
  options.push({ value: operations.animate, label: t('imageToVideo') });
  if (frames) options.push({ value: 'frames', label: labels('frames') });
  return (
    <Choice
      label={t('operation')}
      variant="modes"
      value={frameMode(selected, requireLast)}
      onChange={(value) => onChange(value !== operations.video, value === 'frames')}
      options={options}
    />
  );
}

function frameMode(selected: boolean, requireLast?: boolean) {
  if (!selected) return operations.video;
  return requireLast ? 'frames' : operations.animate;
}

export function canChooseOperation(
  capabilities: ImageCapabilities | VideoCapabilities,
  selected: boolean,
) {
  return (
    (capabilities.text && capabilities.references > 0) ||
    (selected ? capabilities.references < 1 : !capabilities.text)
  );
}
