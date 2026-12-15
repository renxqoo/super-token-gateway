'use client';

import { ArrowDown, ArrowUp, FolderOpen, ImagePlus, X } from 'lucide-react';
import { useContext, useId, useEffect, useRef } from 'react';
import { CreationStyle } from './creation-style';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { useWorkspaceLabels } from './workspace-labels';
import { useReferenceSelection } from './use-reference-selection';
import type { ReferenceLimits } from './reference-images';

const button =
  'inline-grid min-h-8 min-w-8 place-items-center rounded text-on-surface-variant hover:bg-surface-container focus-visible:outline-2 disabled:opacity-40';
const creationButton =
  'inline-grid min-h-8 min-w-8 place-items-center rounded text-on-surface-variant hover:bg-surface-container focus-visible:outline-2 disabled:opacity-40';

export interface ReferenceSlot {
  name: string;
  file?: File;
}

function uploadLabelClass(creation: boolean, canSelect: boolean) {
  const base = creation
    ? 'min-h-12 justify-center border-transparent text-on-surface-variant'
    : 'min-h-16 flex-col justify-center border-transparent text-on-surface-variant';
  if (!canSelect) return `${base} cursor-not-allowed opacity-50`;
  return `${base} cursor-pointer hover:bg-surface-container`;
}

export function ReferenceField({
  label,
  files,
  onChange,
  slots,
  onSlotsChange,
  onPendingChange,
  maximum,
  imageDrop,
  help,
  canSelect = true,
  maxBytes,
  maxDimension,
}: {
  label: string;
  files: readonly File[];
  onChange: (files: File[]) => void;
  slots?: readonly ReferenceSlot[];
  onSlotsChange?: (slots: ReferenceSlot[]) => void;
  onPendingChange?: (pending: boolean) => void;
  maximum: number;
  help?: string;
  imageDrop?: boolean;
  canSelect?: boolean;
} & ReferenceLimits) {
  const t = useTranslations('playground');
  const creation = useContext(CreationStyle);
  const labels = useWorkspaceLabels();
  const id = useId();
  const error = `${id}-error`;
  const { selected, invalid, busy, add, change } = useReferenceSelection({
    files,
    slots,
    onChange,
    onSlotsChange,
    onPendingChange,
    canSelect,
    maximum,
    maxBytes,
    maxDimension,
  });
  return (
    <div className={creation ? 'grid min-w-0 content-start gap-2' : 'grid min-w-0 gap-1.5'}>
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          aria-label={label}
          className={cn(
            'text-xs font-semibold text-on-surface-variant',
            creation && 'text-[13px] font-semibold normal-case text-foreground',
          )}
        >
          {creation || imageDrop ? label : frameLabel(label, t('startImage'), labels)}
        </label>
        <span
          hidden={!creation && (maximum === 1 || selected.length === 0)}
          className="text-xs text-on-surface-variant"
        >
          {selected.length}/{maximum}
        </span>
      </div>
      <div
        className={dropArea(creation, imageDrop, selected[0])}
        tabIndex={0}
        role="group"
        aria-label={label}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void add(Array.from(event.dataTransfer.files));
        }}
        onPaste={(event) => {
          const incoming = Array.from(event.clipboardData.files);
          if (incoming.length > 0) {
            event.preventDefault();
            void add(incoming);
          }
        }}
      >
        <ReferenceUpload
          {...{ creation, label, id, maximum, invalid, canSelect, error, add, imageDrop }}
          firstFile={selected[0]?.file}
        />
        {selected.map((slot, index) => (
          <ReferenceRow
            key={`${slot.name}:${index}`}
            slot={slot}
            index={index}
            count={selected.length}
            maximum={maximum}
            creation={creation}
            frame={!imageDrop}
            onReplace={
              canSelect
                ? (incoming) => {
                    void add(incoming, index);
                  }
                : undefined
            }
            onRemove={() => change(selected.filter((_, at) => at !== index))}
            onMove={(delta) => change(moveReference(selected, index, delta))}
          />
        ))}
      </div>
      {help && (
        <p
          className={cn('text-[11px] text-muted-foreground', creation && 'text-on-surface-variant')}
        >
          {help}
        </p>
      )}
      {busy && (
        <p role="status" className="text-xs">
          {t('convertingReferences')}
        </p>
      )}
      {invalid && (
        <p
          id={error}
          role="alert"
          className={cn('text-xs text-destructive', creation && 'text-destructive')}
        >
          {t('invalidFile')}
        </p>
      )}
    </div>
  );
}

function moveReference(slots: readonly ReferenceSlot[], index: number, delta: number) {
  const next = [...slots];
  [next[index], next[index + delta]] = [next[index + delta], next[index]];
  return next;
}
function ReferenceRow({
  slot,
  index,
  count,
  maximum,
  frame,
  creation,
  onReplace,
  onRemove,
  onMove,
}: {
  slot: ReferenceSlot;
  index: number;
  count: number;
  maximum: number;
  frame: boolean;
  creation: boolean;
  onReplace?: (files: File[]) => void;
  onRemove: () => void;
  onMove: (delta: number) => void;
}) {
  const t = useTranslations('playground');
  const fullFrame = maximum === 1 && Boolean(slot.file);
  const actionButton = cn(
    creation ? creationButton : button,
    fullFrame && 'text-white hover:bg-black/50',
  );
  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-1 rounded-lg p-1 text-xs',
        creation ? 'bg-card text-foreground' : 'bg-surface-lowest text-foreground',
        fullFrame &&
          'relative isolate items-end overflow-hidden bg-black text-white before:absolute before:inset-0 before:-z-10 before:bg-linear-to-t before:from-black/80 before:to-transparent',
        fullFrame && (frame ? 'h-24 rounded-2xl' : 'aspect-video'),
      )}
    >
      {slot.file && <ReferencePreview file={slot.file} fullFrame={fullFrame} />}
      <span
        className={cn(
          'min-w-12 flex-1 truncate',
          fullFrame && 'min-w-0 rounded-full bg-black/50 px-2 py-1 text-[10px]',
        )}
        title={slot.name}
      >
        {slot.name}
        {!slot.file && (
          <span className={cn('block text-destructive', creation && 'text-destructive')}>
            {t('historyReferenceRequired')}
          </span>
        )}
      </span>
      {onReplace && (
        <label
          className={cn(actionButton, 'cursor-pointer focus-within:outline-2')}
          title={t('replaceReference', { name: slot.name })}
        >
          <FolderOpen className="size-4" aria-hidden />
          <input
            type="file"
            className="sr-only"
            accept="image/png,image/jpeg,image/webp"
            aria-label={t('replaceReference', { name: slot.name })}
            onChange={(event) => {
              onReplace(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = '';
            }}
          />
        </label>
      )}
      {maximum > 1 && (
        <>
          <button
            type="button"
            className={actionButton}
            disabled={index === 0}
            aria-label={t('moveReferenceUp', { name: slot.name })}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="size-4" />
          </button>
          <button
            type="button"
            className={actionButton}
            disabled={index === count - 1}
            aria-label={t('moveReferenceDown', { name: slot.name })}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="size-4" />
          </button>
        </>
      )}
      <button
        type="button"
        className={actionButton}
        aria-label={t('remove', { name: slot.name })}
        onClick={onRemove}
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
function ReferencePreview({ file, fullFrame }: { file: File; fullFrame: boolean }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <img
      ref={image}
      alt={file.name}
      className={
        fullFrame
          ? 'absolute inset-0 -z-20 size-full object-cover'
          : 'size-12 rounded object-contain'
      }
    />
  );
}

function frameLabel(label: string, start: string, labels: ReturnType<typeof useWorkspaceLabels>) {
  if (label === start) return labels('startFrame');
  if (label === labels('endFrame')) return label;
  return `${labels('endFrame')} (${labels('optional')})`;
}

function dropArea(creation: boolean, imageDrop: boolean | undefined, selected?: ReferenceSlot) {
  return cn(
    'grid gap-2 rounded-2xl border border-dashed p-2 focus-visible:outline-2',
    creation ? 'border-divider bg-surface' : 'border-transparent bg-surface-low',
    !creation && (imageDrop ? 'min-h-[84px]' : 'min-h-24'),
    !imageDrop && 'min-h-24',
    !imageDrop && selected?.file && 'border-0 p-0',
  );
}
function ReferenceUpload({
  creation,
  label,
  id,
  maximum,
  invalid,
  canSelect,
  error,
  add,
  imageDrop,
  firstFile,
}: {
  creation: boolean;
  label: string;
  id: string;
  maximum: number;
  invalid: boolean;
  canSelect: boolean;
  error: string;
  add: ReturnType<typeof useReferenceSelection>['add'];
  imageDrop?: boolean;
  firstFile?: File;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const dropLabel = maximum > 0 ? labels('dropImages', { count: maximum }) : labels('unsupported');
  const uploadLabel = !creation && label !== t('startImage') ? labels('dropEnd') : t('upload');
  return (
    <label
      className={cn(
        'flex items-center gap-2 rounded-lg border p-2 text-xs focus-within:outline-2',
        uploadLabelClass(creation, canSelect),
        maximum === 1 && firstFile && 'hidden',
      )}
    >
      {creation ? (
        <FolderOpen className="size-4 shrink-0" aria-hidden />
      ) : (
        <ImagePlus className={imageDrop ? 'size-6' : 'size-4'} aria-hidden />
      )}
      {imageDrop ? dropLabel : uploadLabel}
      <input
        id={id}
        type="file"
        aria-label={label}
        className="sr-only"
        accept="image/png,image/jpeg,image/webp"
        multiple={maximum > 1}
        disabled={!canSelect}
        aria-invalid={invalid}
        aria-describedby={invalid ? error : undefined}
        onChange={(event) => {
          void add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = '';
        }}
      />
    </label>
  );
}
