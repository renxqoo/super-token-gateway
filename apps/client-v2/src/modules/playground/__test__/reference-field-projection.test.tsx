import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test } from 'vitest';
import type { VideoCapabilities } from '../contract';
import type { PlaygroundPublication } from '../publication';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ReferenceSettings } from './reference-settings-view';
import { visualReferenceSettings } from '../service/reference-settings.server';

const modelId = 'provider/custom-video';

const capability: VideoCapabilities = {
  modelId,
  kind: 'video',
  minPrompt: 1,
  maxPrompt: 1000,
  text: true,
  references: 0,
  aspectRatios: ['16:9'],
  specifications: [
    { resolution: '720p', durations: [5, 10] },
    { resolution: '1080p', durations: [5] },
  ],
  cameraFixed: false,
  generateAudio: false,
};

function renderFields(
  fields: PlaygroundPublication['fields'],
  core: { durations?: readonly number[]; capability?: VideoCapabilities },
) {
  const settings = visualReferenceSettings(
    {
      modelId,
      kind: 'video',
      inputModalities: ['text'],
      outputModalities: ['video'],
      tasks: [],
      fields,
    },
    playgroundMessages('en').playground,
    core,
  );
  render(
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <ReferenceSettings fields={settings.fields} specifications={settings.videoSpecifications} />
    </NextIntlClientProvider>,
  );
}

function durationOptions(name = 'Duration (seconds)') {
  return within(screen.getByRole('combobox', { name }))
    .getAllByRole('option')
    .map((option) => option.getAttribute('value'));
}

test('Core supplies the missing duration setting and limits it to the selected resolution', () => {
  renderFields(
    [
      {
        name: 'resolution',
        label: 'Published resolution',
        type: 'select',
        required: false,
        options: [
          { value: '1080p', label: 'High' },
          { value: '720p', label: 'Standard' },
        ],
        defaultValue: '1080p',
      },
    ],
    { capability },
  );
  const resolution = screen.getByRole('combobox', { name: 'Published resolution' });
  expect(resolution).toHaveValue('1080p');
  expect(durationOptions()).toEqual(['', '5']);
  fireEvent.change(resolution, { target: { value: '720p' } });
  expect(durationOptions()).toEqual(['', '5', '10']);
});

test('CMS choices outside the Core duration whitelist cannot be selected', () => {
  renderFields(
    [
      {
        name: 'duration',
        label: 'Duration (seconds)',
        type: 'select',
        required: false,
        options: [4, 7, 15].map((value) => ({ value: String(value), label: String(value) })),
      },
    ],
    { durations: [4, 15] },
  );
  expect(durationOptions()).toEqual(['', '4', '15']);
});

test('a CMS duration alias clears an unsupported default without adding a second field', () => {
  renderFields(
    [
      {
        name: 'seconds',
        label: 'Published duration',
        type: 'number',
        required: false,
        min: 5,
        max: 10,
        defaultValue: 10,
      },
    ],
    { durations: [5] },
  );
  expect(screen.getByRole('combobox', { name: 'Published duration' })).toHaveValue('');
  expect(durationOptions('Published duration')).toEqual(['', '5']);
  expect(screen.queryByRole('combobox', { name: 'Duration (seconds)' })).not.toBeInTheDocument();
});

test('a duration field with no supported choices is disabled', () => {
  renderFields(
    [
      {
        name: 'duration',
        label: 'Duration (seconds)',
        type: 'select',
        required: false,
        options: [],
      },
    ],
    { durations: [] },
  );
  expect(screen.getByRole('combobox', { name: 'Duration (seconds)' })).toBeDisabled();
});
