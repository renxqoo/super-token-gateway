import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import type { PlaygroundField } from '../../model-content';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ReferenceSettings } from './reference-settings-view';

test('duration choices respect published steps, defaults, example settings and reset', () => {
  const fields: PlaygroundField[] = [
    {
      name: 'seconds',
      label: 'Clip length',
      type: 'number',
      required: false,
      min: 2,
      max: 8,
      step: 2,
      defaultValue: 4,
    },
    { name: 'seed', label: 'Seed', type: 'number', required: false, min: 0, max: 10 },
  ];
  function settings(preset?: number, revision = 0) {
    return (
      <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
        <ReferenceSettings
          key={revision}
          fields={fields}
          preset={
            preset === undefined
              ? undefined
              : { key: 'example', title: 'Example', prompt: '', settings: { seconds: preset } }
          }
        />
      </NextIntlClientProvider>
    );
  }
  const view = render(settings());
  const duration = screen.getByRole('combobox', { name: 'Clip length' });
  expect(duration).toHaveValue('4');
  expect(
    within(duration)
      .getAllByRole('option')
      .map((option) => option.getAttribute('value')),
  ).toEqual(['', '2', '4', '6', '8']);
  expect(screen.getByRole('spinbutton', { name: 'Seed' })).toBeInTheDocument();
  view.rerender(settings(8));
  expect(duration).toHaveValue('8');
  view.rerender(settings(5));
  expect(duration).toHaveValue('');
  view.rerender(settings(undefined, 1));
  expect(screen.getByRole('combobox', { name: 'Clip length' })).toHaveValue('4');
});

test.each([
  { min: undefined, max: 30 },
  { min: 2, max: undefined },
  { min: 10, max: 2 },
  { min: 0, max: 30 },
  { min: 2, max: 30, step: 0 },
  { min: 2, max: 30, step: 0.5 },
  { min: 2, max: Number.MAX_SAFE_INTEGER },
])('a duration without supported whole-second choices shows a disabled selector: %j', (range) => {
  render(
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <ReferenceSettings
        fields={[
          { name: 'duration', label: 'Duration', type: 'number', required: false, ...range },
        ]}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('combobox', { name: 'Duration' })).toBeDisabled();
  expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
});

test('a published duration enum keeps its default and sends the chosen string value', () => {
  const onChange = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <ReferenceSettings
        fields={[
          {
            name: 'durationSeconds',
            label: 'Duration',
            type: 'select',
            required: false,
            defaultValue: '8',
            options: [
              { value: '4', label: 'Short' },
              { value: '8', label: 'Long' },
            ],
          },
        ]}
        onChange={onChange}
      />
    </NextIntlClientProvider>,
  );
  const duration = screen.getByRole('combobox', { name: 'Duration' });
  expect(duration).toHaveValue('8');
  fireEvent.change(duration, { target: { value: '4' } });
  expect(onChange).toHaveBeenLastCalledWith('durationSeconds', '4');
  fireEvent.change(duration, { target: { value: '' } });
  expect(onChange.mock.lastCall).toEqual(['durationSeconds', undefined]);
});

test('reference resolution changes and example settings cannot retain an unsupported duration', () => {
  const onChange = vi.fn();
  const fields: PlaygroundField[] = [
    {
      name: 'resolution',
      label: 'Resolution',
      type: 'select',
      required: false,
      defaultValue: '720p',
      options: [
        { value: '720p', label: '720p' },
        { value: '1080p', label: '1080p' },
      ],
    },
    {
      name: 'duration',
      label: 'Duration',
      type: 'select',
      required: false,
      defaultValue: '10',
      options: [
        { value: '5', label: '5' },
        { value: '10', label: '10' },
      ],
    },
  ];
  function settings(seconds?: number, revision = 0) {
    return (
      <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
        <ReferenceSettings
          key={revision}
          fields={fields}
          onChange={onChange}
          specifications={[
            { resolution: '720p', durations: [5, 10] },
            { resolution: '1080p', durations: [5] },
          ]}
          preset={
            seconds === undefined
              ? undefined
              : {
                  key: 'example',
                  title: 'Example',
                  prompt: '',
                  settings: { resolution: '1080p', durationSeconds: seconds },
                }
          }
        />
      </NextIntlClientProvider>
    );
  }
  const view = render(settings());
  const duration = screen.getByRole('combobox', { name: 'Duration' });
  const resolution = screen.getByRole('combobox', { name: 'Resolution' });
  expect(duration).toHaveValue('10');
  fireEvent.change(resolution, { target: { value: '1080p' } });
  expect(duration).toHaveValue('');
  expect(within(duration).queryByRole('option', { name: '10 s' })).not.toBeInTheDocument();
  expect(onChange.mock.calls).toContainEqual(['duration', undefined]);
  fireEvent.change(resolution, { target: { value: '720p' } });
  expect(duration).toHaveValue('');
  view.rerender(settings(10));
  expect(duration).toHaveValue('');
  view.rerender(settings(5));
  expect(duration).toHaveValue('5');
  view.rerender(settings(undefined, 1));
  expect(screen.getByRole('combobox', { name: 'Duration' })).toHaveValue('10');
});
