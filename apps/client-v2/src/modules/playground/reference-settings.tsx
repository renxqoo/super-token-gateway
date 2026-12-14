'use client';

import { useState } from 'react';
import type { PlaygroundField, PlaygroundValue } from '../model-content';
import { useTranslations } from '../../lib/i18n';
import type { PlaygroundExample, VideoCapabilities } from './contract';
import { Choice, control, Settings } from './fields';
import { DurationSelect } from './duration-select';
import { durationValues } from './duration-values';
import { isSettingField, settingName, settingNumber, settingValues } from './settings-values';

export function useReferenceSettings({
  revision = 0,
  fields = [],
  onChange,
  preset,
  specifications,
}: {
  revision?: number;
  preset?: PlaygroundExample;
  fields?: readonly PlaygroundField[];
  onChange?: (name: string, value: PlaygroundValue | undefined) => void;
  specifications?: VideoCapabilities['specifications'];
}) {
  const t = useTranslations('playground');
  const [values, setValues] = useState<Record<string, string>>(() =>
    validDurationValues(fields, {}, specifications),
  );
  const [applied, setApplied] = useState<PlaygroundExample>();
  const [lastRevision, setLastRevision] = useState(revision);
  if (revision !== lastRevision) {
    setLastRevision(revision);
    setApplied(undefined);
    setValues(validDurationValues(fields, {}, specifications));
  } else if (preset !== applied) {
    setApplied(preset);
    const selections = settingValues(preset?.settings);
    setValues(
      validDurationValues(
        fields,
        {
          ...values,
          ...Object.fromEntries(
            fields.flatMap((field) =>
              Object.hasOwn(selections, settingName(field.name))
                ? [
                    [
                      field.name,
                      initialValue({ ...field, defaultValue: selections[settingName(field.name)] }),
                    ],
                  ]
                : [],
            ),
          ),
        },
        specifications,
      ),
    );
  }
  const settings = resolutionFields(fields, values, specifications).filter(isSettingField);
  function selection(field: PlaygroundField) {
    return Object.hasOwn(values, field.name) ? values[field.name] : initialValue(field);
  }
  function parameters() {
    return Object.fromEntries(
      settings.map((field) => [field.name, fieldValue(field, selection(field))]),
    );
  }
  const controls =
    settings.length === 0 ? null : (
      <Settings title={t('referenceSettings')}>
        {settings.map((field) => (
          <ReferenceFieldInput
            key={field.name}
            field={field}
            value={selection(field)}
            onChange={(value) => {
              const next = { ...values, [field.name]: value };
              const valid = validDurationValues(fields, next, specifications);
              setValues(valid);
              onChange?.(field.name, fieldValue(field, value));
              for (const [name, selected] of Object.entries(valid))
                if (selected === '' && selected !== next[name])
                  onChange?.(name, fieldValue(field, selected));
            }}
          />
        ))}
      </Settings>
    );
  return { controls, parameters };
}

function resolutionFields(
  fields: readonly PlaygroundField[],
  values: Record<string, string>,
  specifications: VideoCapabilities['specifications'] | undefined,
) {
  const field = fields.find(({ name }) => settingName(name) === 'resolution');
  const resolution = field ? (values[field.name] ?? initialValue(field)) : '';
  if (!specifications || !resolution) return fields;
  const durations = specifications.find((spec) => spec.resolution === resolution)?.durations ?? [];
  return fields.map((entry) =>
    settingName(entry.name) === 'durationSeconds'
      ? {
          ...entry,
          options: durationValues(entry)
            .filter((value) => durations.includes(value))
            .map((value) => ({ value: String(value), label: String(value) })),
        }
      : entry,
  );
}

function validDurationValues(
  fields: readonly PlaygroundField[],
  values: Record<string, string>,
  specifications: VideoCapabilities['specifications'] | undefined,
) {
  const next = { ...values };
  for (const field of resolutionFields(fields, values, specifications)) {
    if (settingName(field.name) !== 'durationSeconds') continue;
    const value = settingNumber(values[field.name] ?? initialValue(field));
    if (value !== undefined && !durationValues(field).includes(value)) next[field.name] = '';
  }
  return next;
}

function initialValue(field: PlaygroundField) {
  const value = field.defaultValue;
  if (value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function fieldValue(field: PlaygroundField, value: string) {
  if (field.type === 'number') return value === '' ? undefined : Number(value);
  if (field.type === 'boolean') return value === '' ? undefined : value === 'true';
  return value === '' ? undefined : value;
}

function ReferenceFieldInput({
  field,
  value,
  onChange,
}: {
  field: PlaygroundField;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('playground');
  if (settingName(field.name) === 'durationSeconds')
    return (
      <div className="col-span-2">
        <DurationSelect
          label={field.label}
          value={settingNumber(value)}
          onChange={(seconds) => onChange(seconds === undefined ? '' : String(seconds))}
          durations={durationValues(field)}
        />
      </div>
    );
  if (field.type === 'select')
    return (
      <Choice
        label={field.label}
        value={value}
        onChange={onChange}
        options={[
          { value: '', label: t('auto') },
          ...(field.options ?? []).filter((option) => option.value !== ''),
        ]}
      />
    );
  if (field.type === 'boolean')
    return (
      <Choice
        label={field.label}
        value={value}
        onChange={onChange}
        options={[
          { value: '', label: t('auto') },
          { value: 'true', label: t('yes') },
          { value: 'false', label: t('no') },
        ]}
      />
    );
  return (
    <label className="col-span-2 grid min-w-0 gap-2 text-xs font-medium text-on-surface-variant">
      {field.label}
      {['textarea', 'array', 'object'].includes(field.type) ? (
        <textarea
          value={value}
          className={control}
          maxLength={20_000}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          type={field.type === 'number' ? 'number' : 'text'}
          value={value}
          className={control}
          min={field.min}
          max={field.max}
          step={field.step ?? 'any'}
          maxLength={2000}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );
}
