import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import type { PlaygroundAccess } from '../access';
import { TextPlayground } from '../text-playground';

const { sendMessage, transport } = vi.hoisted(() => ({
  sendMessage: vi.fn(() => Promise.resolve()),
  transport: { streaming: false },
}));
vi.mock('../access', () => ({
  PlaygroundScope: ({ children }: { children: (value: PlaygroundAccess) => ReactNode }) => (
    <NextIntlClientProvider
      locale="en"
      messages={{ ...playgroundMessages('en'), studio: { unavailable: 'Unavailable' } }}
    >
      {children({
        identity: { id: '7', issuer: 'https://core.example' },
        restoring: false,
        requestSignIn: vi.fn(),
      })}
    </NextIntlClientProvider>
  ),
}));
vi.mock('../chat-history', () => ({
  useChatPersistence: vi.fn(),
  useChatHistory: () => ({ initial: null, save: vi.fn(), unavailable: false, cleared: false }),
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../use-chat-request', () => ({
  useChatRequest: () => {
    const [messages, setMessages] = useState([
      { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Show the example' }] },
      {
        id: 'reply',
        role: 'assistant',
        metadata: { inputTokens: 256, outputTokens: 128 },
        parts: [{ type: 'text', text: 'Use **bold**' }],
      },
    ]);
    return {
      messages,
      setMessages,
      status: transport.streaming ? 'streaming' : 'ready',
      requests: [],
      sendMessage,
      clearSubmission: vi.fn(),
      clearError: vi.fn(),
      stop: vi.fn(),
    };
  },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  sendMessage.mockClear();
  transport.streaming = false;
});
function studio() {
  return render(studioView());
}
function studioView() {
  return (
    <TextPlayground
      model={{
        id: 'chat/example',
        name: 'Example',
        locale: 'en',
        slug: 'chat-example',
        contextWindowTokens: 8192,
      }}
      settings={{
        maxOutputTokens: 4096,
        temperature: { min: 0, max: 1 },
        reasoningEfforts: [{ label: 'High', value: 'high' }],
      }}
      renderNavigation={(locked) => (
        <button type="button" disabled={locked}>
          Choose model
        </button>
      )}
      renderHeader={(locked) => (
        <button type="button" disabled={locked}>
          Switch mode
        </button>
      )}
    />
  );
}

test('studio exports only the displayed conversation as Markdown and releases its download URL', async () => {
  const downloads: Blob[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
    if (value instanceof Blob) downloads.push(value);
    return 'blob:conversation';
  });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  let download = '';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    ({ download } = this);
  });
  studio();
  fireEvent.change(screen.getByRole('textbox', { name: 'System prompt' }), {
    target: { value: 'Private settings' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Unsent message' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Export MD' }));
  expect(download).toBe('oneaster-chat.md');
  expect(downloads).toHaveLength(1);
  expect(await downloads[0].text()).toBe(
    '## You\n\nShow the example\n\n## Example\n\nUse **bold**',
  );
  expect(revoke).toHaveBeenCalledWith('blob:conversation');
  expect(sendMessage).not.toHaveBeenCalled();
});

test('studio toggles the JSON preview and shows the token usage returned by Core', () => {
  studio();
  const log = within(screen.getByRole('log'));
  expect(log.getByText('bold')).toBeVisible();
  expect(screen.getByText('384 / 8,192')).toBeVisible();
  expect(screen.getByText('256 / 128')).toBeVisible();
  fireEvent.click(screen.getByRole('switch', { name: 'Output JSON' }));
  expect(log.getByText(/"content": "Use \*\*bold\*\*"/)).toBeVisible();
  expect(sendMessage).not.toHaveBeenCalled();
});

test('studio reset clears both conversation and system settings', () => {
  studio();
  const log = within(screen.getByRole('log'));
  expect(log.getByText('Show the example')).toBeVisible();
  const system = screen.getByRole('textbox', { name: 'System prompt' });
  fireEvent.change(system, { target: { value: 'Keep it concise' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reset chat' }));
  expect(system).toHaveValue('');
  expect(log.queryByText('Show the example')).toBeNull();
  expect(screen.getByRole('button', { name: 'Export MD' })).toBeDisabled();
  expect(sendMessage).not.toHaveBeenCalled();
});

test('studio submits only supported reasoning settings and locks both selectors during the budget check', async () => {
  const budget = Promise.withResolvers<Response>();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => budget.promise),
  );
  studio();
  const temperature = screen.getByRole('slider', { name: 'Temperature slider' });
  fireEvent.change(temperature, { target: { value: '0.7' } });
  fireEvent.click(screen.getByRole('switch', { name: 'Reasoning effort' }));
  expect(temperature).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'System prompt' }), {
    target: { value: 'Brief replies' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'More' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.getByRole('button', { name: 'Choose model' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Switch mode' })).toBeDisabled();
  budget.resolve(
    Response.json({
      input_tokens: 300,
      method: 'estimate',
      exact: false,
      contextWindowTokens: 8192,
    }),
  );
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ parts: [{ type: 'text', text: 'More' }] }),
    {
      body: expect.objectContaining({
        systemPrompt: 'Brief replies',
        settings: { reasoningEffort: 'high', temperature: undefined, maxOutputTokens: 4096 },
      }),
    },
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Switch mode' })).toBeEnabled());
});

test('inserting a text file changes only the editable draft and refuses binary input', async () => {
  const { container } = studio();
  const input = container.querySelector('input[type=file]');
  if (!input) throw new Error('Missing file input');
  const draft = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(draft, { target: { value: 'Read this' } });
  fireEvent.change(input, { target: { files: [new File(['Hello'], 'hello.txt')] } });
  await waitFor(() => expect(draft).toHaveValue('Read this\nHello'));
  fireEvent.change(input, { target: { files: [new File(['unsafe'], 'binary.png')] } });
  expect(screen.getByRole('alert')).toHaveTextContent('UTF-8');
  expect(draft).toHaveValue('Read this\nHello');
  expect(sendMessage).not.toHaveBeenCalled();
});

test('stream display can be paused until the in-flight response finishes without resending it', () => {
  transport.streaming = true;
  const view = studio();
  const log = within(screen.getByRole('log'));
  expect(log.getByText('bold')).toBeVisible();
  fireEvent.click(screen.getByRole('switch', { name: 'Show stream' }));
  expect(log.queryByText('bold')).toBeNull();
  expect(log.getByRole('status')).toHaveTextContent('Waiting for response');
  transport.streaming = false;
  view.rerender(studioView());
  expect(log.getByText('bold')).toBeVisible();
  expect(sendMessage).not.toHaveBeenCalled();
});
