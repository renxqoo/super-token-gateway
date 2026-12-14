import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { publishedModelViewFixture } from '../../models/testing';
import { modelPricingFixture } from '../../models/testing/pricing';
import { projectPlaygroundModel } from '../service/model-projection.server';
import type { PlaygroundModel } from '../contract';
import type { PlaygroundAccess } from '../access';
import { TextPlayground } from '../text-playground';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';

const { request, access } = vi.hoisted(() => ({
  request: vi.fn(),
  access: {
    identity: { id: '42', issuer: 'https://core.example' },
    restoring: false,
    requestSignIn: vi.fn(),
  },
}));
vi.mock('../access', () => ({
  PlaygroundScope: ({ children }: { children: (value: PlaygroundAccess) => ReactNode }) => (
    <NextIntlClientProvider
      locale="en"
      messages={{ ...playgroundMessages('en'), studio: { unavailable: 'Model unavailable' } }}
    >
      {children(access)}
    </NextIntlClientProvider>
  ),
}));
vi.mock('../use-chat-request', () => ({ useChatRequest: request }));
vi.mock('../chat-history', () => ({
  useChatPersistence: vi.fn(),
  useChatHistory: () => ({ initial: null, unavailable: false, cleared: false, save: vi.fn() }),
}));
vi.mock('../../../lib/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const messages = Array.from({ length: 20 }, (_, index) => [
  { id: `u${index + 1}`, role: 'user', parts: [{ type: 'text', text: `Question ${index + 1}` }] },
  {
    id: `a${index + 1}`,
    role: 'assistant',
    parts: [{ type: 'text', text: `Answer ${index + 1}` }],
  },
]).flat();
function renderConversation(
  model: PlaygroundModel = {
    id: 'published/chat',
    slug: 'published-chat',
    locale: 'en',
    name: 'Chat',
    contextWindowTokens: 32000,
  },
) {
  return render(
    <TextPlayground
      model={model}
      settings={{ maxOutputTokens: 4096, temperature: { min: 0, max: 2 }, reasoningEfforts: [] }}
    />,
  );
}
beforeEach(() => {
  request.mockReturnValue({
    messages,
    sendMessage: vi.fn(() => Promise.resolve()),
    stop: vi.fn(),
    status: 'ready',
    setMessages: vi.fn(),
    clearError: vi.fn(),
    clearSubmission: vi.fn(),
    recovering: false,
  });
});
afterEach(() => vi.unstubAllGlobals());

test('40 completed messages do not disable the 21st question and remove only the oldest complete turn', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        Response.json({
          input_tokens: 200,
          method: 'estimate',
          exact: false,
          contextWindowTokens: 32000,
        }),
      ),
    ),
  );
  renderConversation();
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Question 21' },
  });
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(request.mock.results[0].value.sendMessage).toHaveBeenCalled());
  const [[history]] = request.mock.results[0].value.setMessages.mock.calls;
  expect(history).toHaveLength(40);
  expect(history[0].id).toBe('u1');
  const submitted = request.mock.results[0].value.sendMessage.mock.calls[0][1].body.contextMessages;
  expect(submitted).toHaveLength(39);
  expect(submitted[0]).toEqual({ role: 'user', content: 'Question 2' });
  expect(request.mock.results[0].value.sendMessage.mock.calls[0][0].parts).toEqual([
    { type: 'text', text: 'Question 21' },
  ]);
});

test('an error in a new chat cannot expose the previous chat prompt for reuse', async () => {
  renderConversation();
  const input = screen.getByRole('textbox', { name: 'Message' });
  const send = screen.getByRole('button', { name: 'Send' });
  fireEvent.change(input, { target: { value: 'Previous private prompt' } });
  fireEvent.click(send);
  await waitFor(() => expect(request.mock.results[0].value.sendMessage).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Max output tokens' }), {
    target: { value: '4097' },
  });
  fireEvent.change(input, { target: { value: 'New question' } });
  fireEvent.click(send);
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('Check the prompt, model settings'),
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reuse last prompt' })).not.toBeInTheDocument();
  expect(input).toHaveValue('New question');
});

test('an SDK connection error alone never announces a generation failure', () => {
  request.mockReturnValue({
    ...request.getMockImplementation()?.(),
    error: new TypeError('network connection lost'),
    status: 'error',
  });
  renderConversation();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByText('Answer 20')).toBeVisible();
});

test('a balance rejection shows feedback and message editing without recovery or prompt reuse actions', async () => {
  const question = {
    id: 'rejected',
    role: 'user',
    parts: [{ type: 'text', text: 'Rejected question' }],
  };
  request.mockReturnValue({
    ...request.getMockImplementation()?.(),
    messages: [question],
    requests: [{ userMessageId: question.id, unfinished: true }],
  });
  renderConversation();
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'Rejected question' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(request.mock.results[0].value.sendMessage).toHaveBeenCalled());
  act(() => {
    const callbacks = request.mock.calls.at(-1)?.[2];
    callbacks.onFeedback({ kind: 'error', message: 'balance' });
    callbacks.onResponse(new Response(null, { status: 403 }));
  });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Insufficient balance. Add credits to continue.',
  );
  expect(input).toHaveValue('Rejected question');
  expect(screen.queryAllByRole('button', { name: 'Check original request' })).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Reuse last prompt' })).not.toBeInTheDocument();
  fireEvent.change(input, { target: { value: 'Another draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  expect(input).toHaveValue('Rejected question');
});

test('changing the draft while a budget lookup is pending cancels its authority to send', async () => {
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => response.promise),
  );
  renderConversation();
  const message = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(message, { target: { value: 'Original draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  fireEvent.change(message, { target: { value: 'Revised draft' } });
  response.resolve(
    Response.json({
      input_tokens: 200,
      method: 'estimate',
      exact: false,
      contextWindowTokens: 32000,
    }),
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  expect(request.mock.results[0].value.sendMessage).not.toHaveBeenCalled();
  expect(message).toHaveValue('Revised draft');
});

function tieredChat() {
  const published = publishedModelViewFixture();
  published.modelId = 'published/chat';
  published.modelKind = 'text';
  const rows = [{ minExclusive: 0, maxInclusive: 100 }, { minExclusive: 100 }].flatMap(
    (contextRange, i) =>
      (['input', 'output'] as const).map((tokenDirection) => ({
        code: `${tokenDirection}-${i}`,
        unit: 'million_tokens' as const,
        tokenDirection,
        contextRange,
        priceMicro: (tokenDirection === 'input' ? ['2000000', '4000000'] : ['6000000', '12000000'])[
          i
        ],
      })),
  );
  const detail = modelPricingFixture({
    modelName: published.modelId,
    kind: 'text',
    available: true,
    supportsChat: true,
    rows,
    textQuote: null,
  });
  return projectPlaygroundModel(published, { status: 'available', detail }, 'en').identity;
}

test('Run uses the published input tier at the boundary and updates the estimate when the draft grows', () => {
  request.mockReturnValue({ ...request.getMockImplementation()?.(), messages: [] });
  renderConversation(tieredChat());
  const message = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Max output tokens' }), {
    target: { value: '50' },
  });
  fireEvent.change(message, { target: { value: 'abcd' } });
  expect(screen.getByRole('button', { name: /^Run/ })).toHaveTextContent('Est. $0.0005');
  fireEvent.change(message, { target: { value: 'abcde' } });
  expect(screen.getByRole('button', { name: /^Run/ })).toHaveTextContent('Est. $0.001004');
});

test('a reply with only a status code leaves no empty usage bar', () => {
  request.mockReturnValue({
    ...request.getMockImplementation()?.(),
    messages: [messages[0], { ...messages[1], metadata: { status: 200 } }],
  });
  renderConversation();
  expect(screen.getByText('Answer 1')).toBeVisible();
  expect(screen.queryByText('200 OK')).not.toBeInTheDocument();
  expect(screen.queryByText(/TTFT/)).not.toBeInTheDocument();
  expect(screen.queryByText('— tokens')).not.toBeInTheDocument();
});

test.each([
  { metadata: { inputTokens: 0, outputTokens: 0 }, visible: '0 tokens', missing: '— TTFT' },
  { metadata: { ttftMs: 0 }, visible: '0.00s TTFT', missing: '— tokens' },
])(
  'the usage bar shows $visible without placeholders for missing metrics',
  ({ metadata, visible, missing }) => {
    request.mockReturnValue({
      ...request.getMockImplementation()?.(),
      messages: [messages[0], { ...messages[1], metadata }],
    });
    renderConversation();
    expect(screen.getByText(visible)).toBeVisible();
    expect(screen.queryByText(missing)).not.toBeInTheDocument();
  },
);

test('the completed reply uses reported usage and latency independent of the next draft', () => {
  request.mockReturnValue({
    ...request.getMockImplementation()?.(),
    messages: [
      messages[0],
      {
        ...messages[1],
        metadata: { inputTokens: 100, outputTokens: 50, ttftMs: 620, status: 200 },
      },
    ],
  });
  renderConversation(tieredChat());
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Another question' },
  });
  expect(screen.getByText('150 tokens')).toBeVisible();
  expect(screen.getByText('0.62s TTFT')).toBeVisible();
  expect(screen.getByText('200 OK')).toBeVisible();
  expect(screen.getByText('$0.0005')).toBeVisible();
});
