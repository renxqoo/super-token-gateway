import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { fireEvent, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';
import type { PlaygroundAccess } from '../access';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { TextPlayground, chatSettings } from '..';

vi.mock('../access', () => ({
  PlaygroundScope: ({ children }: { children: (access: PlaygroundAccess) => ReactNode }) => (
    <NextIntlClientProvider
      locale="en"
      messages={{ ...playgroundMessages('en'), studio: { unavailable: 'Model unavailable' } }}
    >
      {children({ identity: null, restoring: false, requestSignIn: vi.fn() })}
    </NextIntlClientProvider>
  ),
}));
vi.mock('../../../lib/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

test('published controls allow editing supported settings without a reset action', () => {
  const id = 'gpt-6-sol';
  render(
    <TextPlayground
      model={{ id, name: id, slug: id, locale: 'en', availability: 'unavailable' }}
      settings={chatSettings({
        modelId: id,
        kind: 'text',
        inputModalities: ['text'],
        outputModalities: ['text'],
        tasks: ['chat', 'reasoning'],
        fields: [
          {
            name: 'temperature',
            label: 'Temperature',
            type: 'number',
            required: false,
            min: 0,
            max: 2,
          },
          {
            name: 'reasoning_effort',
            label: 'Reasoning',
            type: 'select',
            required: false,
            options: [{ value: 'high', label: 'High' }],
          },
        ],
        maxOutputTokens: 128000,
      })}
    />,
  );

  const limit = screen.getByRole('spinbutton', { name: 'Max output tokens' });
  const reasoning = screen.getByRole('combobox', { name: 'Reasoning effort' });
  expect(screen.queryByRole('button', { name: 'Reset settings' })).not.toBeInTheDocument();
  expect(limit).toBeVisible();
  expect(limit).toHaveAttribute('max', '128000');
  expect(screen.queryByRole('option', { name: 'max' })).not.toBeInTheDocument();
  const temperature = screen.getByRole('spinbutton', { name: 'Temperature' });
  expect(temperature).toBeVisible();
  expect(temperature).toBeEnabled();
  expect(temperature).not.toHaveAccessibleDescription();
  fireEvent.change(reasoning, { target: { value: '' } });
  expect(temperature).toBeEnabled();
  expect(temperature).not.toHaveAccessibleDescription();
  fireEvent.change(temperature, { target: { value: '0.7' } });
  fireEvent.change(reasoning, { target: { value: 'high' } });
  expect(temperature).toBeDisabled();
  expect(temperature).toHaveValue(null);
  fireEvent.change(reasoning, { target: { value: '' } });
  fireEvent.change(temperature, { target: { value: '0.7' } });
  fireEvent.change(limit, { target: { value: '1000' } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  const prompt = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(prompt, { target: { value: 'Keep the chat draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.getByRole('status')).toHaveTextContent('Model unavailable');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(limit).toHaveValue(1000);
  expect(temperature).toHaveValue(0.7);
  expect(prompt).toHaveValue('Keep the chat draft');
});

test('published output capacity is not clamped to the platform default of 4096', () => {
  const settings = chatSettings({
    modelId: 'published/chat',
    kind: 'text',
    inputModalities: ['text'],
    outputModalities: ['text'],
    tasks: ['chat'],
    fields: [],
    maxOutputTokens: 32000,
  });
  expect(settings.maxOutputTokens).toBe(32000);
});

test('Reset restores the published form even when only output tokens and system instructions changed', () => {
  const model = {
    id: 'test',
    name: 'Test',
    slug: 'test',
    locale: 'en',
    referenceFields: [
      {
        name: 'max_tokens',
        type: 'number' as const,
        label: 'Budget',
        required: false,
        defaultValue: 512,
      },
    ],
  };
  render(
    <TextPlayground
      model={model}
      settings={{ maxOutputTokens: 8000, temperature: undefined, reasoningEfforts: [] }}
    />,
  );
  const limit = screen.getByRole('spinbutton', { name: 'Max output tokens' });
  fireEvent.change(limit, { target: { value: '1200' } });
  const system = screen.getByLabelText('System prompt');
  fireEvent.change(system, { target: { value: 'Explain this simply' } });
  const reset = screen.getByRole('button', { name: 'Reset' });
  expect(reset).toBeEnabled();
  fireEvent.click(reset);
  expect(limit).toHaveValue(512);
  expect(system).toHaveValue('');
  const slider = screen.getByRole('slider', { name: 'Max output tokens' });
  fireEvent.change(slider, { target: { value: '1024' } });
  expect(limit).toHaveValue(1024);
});

const standardChat = {
  modelId: 'catalog/chat',
  kind: 'text',
  inputModalities: ['text'],
  outputModalities: ['text'],
  tasks: ['chat', 'reasoning'],
  fields: [],
  maxOutputTokens: 32000,
};

function renderStandard() {
  render(
    <TextPlayground
      model={{
        id: 'catalog/chat',
        slug: 'catalog-chat',
        locale: 'en',
        name: 'Chat',
        supportsTools: true,
      }}
      settings={chatSettings(standardChat)}
    />,
  );
}

test('a reasoning chat without a custom parameter table still offers the three levels, sampling and a tool availability switch', () => {
  renderStandard();
  const temperature = screen.getByRole('slider', { name: 'Temperature slider' });
  fireEvent.change(temperature, { target: { value: '0.7' } });
  expect(screen.getByRole('spinbutton', { name: 'Temperature' })).toHaveValue(0.7);
  for (const name of ['Low', 'Medium', 'High']) {
    const button = screen.getByRole('button', { name });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(temperature).toBeDisabled();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Auto' }));
  expect(temperature).toBeEnabled();
  expect(screen.getByRole('switch', { name: 'Tool Calling' })).toBeDisabled();
  expect(screen.getByRole('spinbutton', { name: 'Max output tokens' })).toHaveAttribute(
    'max',
    '32000',
  );
});

test('the chat settings do not duplicate the message input in the results pane', () => {
  renderStandard();
  const panel = within(screen.getByRole('region', { name: 'Generation results' }));
  expect(panel.getByRole('textbox', { name: 'Message' })).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'Prompt' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('System prompt')).toBeInTheDocument();
});

test('typing and resetting the chat message updates both Run and Send', () => {
  renderStandard();
  const message = screen.getByRole('textbox', { name: 'Message' });
  const run = screen.getByRole('button', { name: 'Run' });
  const send = screen.getByRole('button', { name: 'Send' });
  expect(run).toBeDisabled();
  expect(send).toBeDisabled();
  fireEvent.change(message, { target: { value: 'Start a chat' } });
  expect(run).toBeEnabled();
  expect(send).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  expect(message).toHaveValue('');
  expect(run).toBeDisabled();
  expect(send).toBeDisabled();
});

test('an explicit publication restricts reasoning and temperature even when the task supports both', () => {
  const settings = chatSettings({
    ...standardChat,
    fields: [
      {
        name: 'temperature',
        type: 'number',
        label: 'Temperature',
        min: 0.2,
        max: 0.6,
        required: false,
      },
      {
        name: 'reasoning_effort',
        type: 'select',
        label: 'Effort',
        options: [{ label: 'Low', value: 'low' }],
        required: false,
      },
    ],
  });
  expect(settings.reasoningEfforts.map((o) => o.value)).toEqual(['low']);
  expect(settings.temperature).toEqual({ min: 0.2, max: 0.6 });
  expect(chatSettings({ ...standardChat, tasks: ['chat'] }).reasoningEfforts).toEqual([]);
});
