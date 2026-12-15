import type { ReactNode } from 'react';

import { render, screen, within } from '@testing-library/react';

import { NextIntlClientProvider } from 'next-intl';
import { expect, test } from 'vitest';
import { ModelCapabilities } from '../../index';

import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';

function view(children: ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={readPublishedTestMessages('en')} timeZone="UTC">
      {children}
    </NextIntlClientProvider>,
  );
}

test('unrecognized publication cannot display a default ability or open a capability panel', () => {
  view(
    <ModelCapabilities
      model={{ tasks: [], capabilities: ['unknown-feature'], inputModalities: ['pdf'] }}
      variant="compact"
    />,
  );
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByText('Text')).not.toBeInTheDocument();
});

test('panel keeps tasks, modalities and feature publication independent and never calls absent facts unsupported', () => {
  view(
    <ModelCapabilities
      model={{ tasks: ['image-generation'], capabilities: ['prompt-caching'] }}
      variant="panel"
    />,
  );
  const output = screen.getByRole('region', { name: 'Output' });
  expect(within(output).getByTitle('Image generation · Supported')).toBeVisible();
  expect(within(output).queryByText('Image')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Input' })).not.toBeInTheDocument();
  expect(screen.queryByText('Reasoning')).not.toBeInTheDocument();
  expect(screen.getByTitle('Prompt caching · Supported')).toBeVisible();
  expect(screen.queryByText('Not supported')).not.toBeInTheDocument();
  expect(screen.queryByText(/implicit|explicit|realtime|web search/i)).not.toBeInTheDocument();
});

test('inline output does not infer a task from a published modality', () => {
  view(
    <ModelCapabilities model={{ outputModalities: ['audio'] }} variant="inline" scope="output" />,
  );
  expect(screen.getByText('Audio')).toBeVisible();
  expect(screen.queryByText(/generation|recognition|embedding/i)).not.toBeInTheDocument();
});

test('an inline task summary excludes the input modalities published for the same model', () => {
  view(
    <ModelCapabilities
      model={{ tasks: ['coding'], inputModalities: ['image'] }}
      variant="inline"
      scope="tasks"
    />,
  );
  expect(screen.getByText('Coding')).toBeVisible();
  expect(screen.queryByText('Image')).not.toBeInTheDocument();
});

test('audio output and audio tasks remain in separately named lists without conflicting statuses', () => {
  view(
    <ModelCapabilities
      model={{ outputModalities: ['audio'], tasks: ['speech-generation'] }}
      variant="panel"
    />,
  );
  const output = screen.getByRole('region', { name: 'Output' });
  const modalities = within(output).getByRole('list', { name: 'Output' });
  const tasks = within(output).getByRole('list', { name: 'Task' });
  expect(within(modalities).getAllByText('Audio')).toHaveLength(1);
  expect(within(modalities).getByTitle('Audio · Supported')).toBeVisible();
  expect(within(tasks).getByTitle('Speech generation · Supported')).toBeVisible();
  expect(screen.queryByText(/mediaStudio\./)).not.toBeInTheDocument();
  expect(screen.queryByText('Unpublished')).not.toBeInTheDocument();
  expect(within(output).getByRole('heading', { name: 'Task' })).toBeVisible();
});

test('panel shows only published capabilities and omits empty source groups', () => {
  view(
    <ModelCapabilities
      model={{ inputModalities: ['text'], tasks: ['reasoning'], capabilities: ['tool-use'] }}
      variant="panel"
    />,
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText('Text')).toBeVisible();
  expect(screen.getByText('Reasoning')).toBeVisible();
  expect(screen.getByText('Tool use')).toBeVisible();
  expect(screen.queryByText('Image generation')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Output' })).not.toBeInTheDocument();
});
