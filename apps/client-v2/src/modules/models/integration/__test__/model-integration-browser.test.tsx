import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';
import { copyText } from '../../../../lib/copy-text';
import { ModelIntegrationBrowser } from '../model-integration-browser';
import type { PublicIntegrationExamples } from '../../../../lib/content/contracts.generated';

vi.mock('../../../../lib/copy-text', () => ({ copyText: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const choices = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    title: 'Basic request',
    description: '',
    flowKey: 'chat.json',
    recipeKeys: ['core.http'],
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    title: 'Streaming request',
    description: '',
    flowKey: 'chat.sse',
    recipeKeys: ['core.http'],
  },
];
function examples(): PublicIntegrationExamples {
  return {
    modelId: 'exact/model',
    recipeKey: 'core.http',
    profileKey: 'core.chat',
    flowKey: 'chat.json',
    exampleId: '10000000-0000-4000-8000-000000000001',
    examples: [
      {
        key: 'curl',
        language: 'cURL',
        code: '  curl "https://api.example.test"\n',
        requirements: [],
      },
      {
        key: 'typescript',
        language: 'TypeScript',
        code: "import { run } from 'actual-sdk'\nawait run('exact/model')\n",
        requirements: ['Install the published SDK dependency.'],
      },
    ],
    agentInstructions: 'Use exact/model with the published request.',
    documentationUrl: 'https://docs.example.test/model',
  };
}
function view(initial: PublicIntegrationExamples | null = examples(), available = choices) {
  return render(
    <NextIntlClientProvider locale="en" messages={readPublishedTestMessages('en')}>
      <ModelIntegrationBrowser
        slug="model"
        locale="en"
        modelId="exact/model"
        examples={available}
        initial={initial}
      />
    </NextIntlClientProvider>,
  );
}

test('integration panel shows published SDK requirements outside the exact copied code with no action footer', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  vi.mocked(copyText).mockResolvedValue(true);
  const { container } = view();
  expect(screen.getByRole('tab', { name: 'OpenAI API', selected: true })).toBeVisible();
  expect(screen.queryByRole('tab', { name: 'Claude Code' })).not.toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: 'AI SDK' })).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Completions API', selected: true })).toBeVisible();
  expect(container.querySelector('pre code')?.textContent).toBe(
    '  curl "https://api.example.test"\n',
  );
  fireEvent.click(screen.getByRole('tab', { name: 'TypeScript' }));
  expect(screen.getByRole('tab', { name: 'TypeScript', selected: true })).toBeVisible();
  expect(container.querySelector('pre code')?.textContent).toBe(
    "import { run } from 'actual-sdk'\nawait run('exact/model')\n",
  );
  expect(screen.getByText('Install the published SDK dependency.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copied to clipboard'));
  expect(copyText).toHaveBeenLastCalledWith(
    "import { run } from 'actual-sdk'\nawait run('exact/model')\n",
  );
  expect(
    screen.queryByRole('button', { name: 'Copy integration instructions' }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Read the documentation' })).not.toBeInTheDocument();
  expect(fetcher).not.toHaveBeenCalled();
});

test('a streaming initial scenario loads the published non-streaming example by default', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(examples()));
  vi.stubGlobal('fetch', fetcher);
  view({ ...examples(), exampleId: '10000000-0000-4000-8000-000000000002', flowKey: 'chat.sse' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    '/api/content-integrations?slug=model&locale=en&exampleId=10000000-0000-4000-8000-000000000001&recipeKey=core.http',
  );
  expect(await screen.findByRole('tab', { name: 'cURL' })).toBeVisible();
});

test('Anthropic API loads its published Messages code and preserves exact model selection', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const { container } = view(examples(), [
    { ...choices[0], recipeKeys: ['core.http', 'core.anthropic'] },
  ]);
  fireEvent.click(screen.getByRole('tab', { name: 'Anthropic API' }));
  expect(screen.getByRole('tab', { name: 'Messages API', selected: true })).toBeVisible();
  expect(container.querySelector('pre')).not.toBeInTheDocument();
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    '/api/content-integrations?slug=model&locale=en&exampleId=10000000-0000-4000-8000-000000000001&recipeKey=core.anthropic',
  );
  pending.resolve(
    Response.json({
      ...examples(),
      recipeKey: 'core.anthropic',
      examples: [
        {
          key: 'python',
          language: 'python',
          code: 'client.messages.create(model="exact/model")',
          requirements: ['pip install anthropic'],
        },
      ],
    }),
  );
  expect(await screen.findByText('pip install anthropic')).toBeVisible();
  expect(container.querySelector('pre code')?.textContent).toBe(
    'client.messages.create(model="exact/model")',
  );
  fireEvent.click(screen.getByRole('tab', { name: 'OpenAI API' }));
  expect(container.querySelector('pre code')?.textContent).toBe(
    '  curl "https://api.example.test"\n',
  );
});

test('a streaming example is independent of a JSON example', () => {
  view({ ...examples(), exampleId: '10000000-0000-4000-8000-000000000002', flowKey: 'chat.sse' }, [
    choices[1],
  ]);
  expect(screen.getByRole('tab', { name: 'cURL' })).toBeVisible();
});
test('published Responses API is clickable inside OpenAI and loads its own code', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const { container } = view(examples(), [
    { ...choices[0], recipeKeys: ['core.http', 'core.responses', 'core.anthropic'] },
  ]);
  const responses = screen.getByRole('tab', { name: 'Responses API' });
  expect(responses).not.toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(responses);
  expect(screen.getByRole('tab', { name: 'OpenAI API', selected: true })).toBeVisible();
  expect(screen.getByRole('tab', { name: 'Responses API', selected: true })).toBeVisible();
  expect(container.querySelector('pre')).not.toBeInTheDocument();
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    '/api/content-integrations?slug=model&locale=en&exampleId=10000000-0000-4000-8000-000000000001&recipeKey=core.responses',
  );
  pending.resolve(
    Response.json({
      ...examples(),
      recipeKey: 'core.responses',
      examples: [
        {
          key: 'python',
          language: 'python',
          code: 'client.responses.create(model="exact/model")',
          requirements: ['pip install openai'],
        },
      ],
    }),
  );
  expect(await screen.findByText('pip install openai')).toBeVisible();
  expect(container.querySelector('pre code')?.textContent).toBe(
    'client.responses.create(model="exact/model")',
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Completions API' }));
  expect(container.querySelector('pre code')?.textContent).toBe(
    '  curl "https://api.example.test"\n',
  );
});

test('changing a published media scenario hides stale code and requests the exact selection', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const available = choices.map((item, index) => ({
    ...item,
    title: index ? 'HD request' : 'Basic request',
    flowKey: 'image.generate',
  }));
  view({ ...examples(), profileKey: 'core.image-tasks', flowKey: 'image.generate' }, available);
  fireEvent.click(screen.getByRole('tab', { name: 'HD request' }));
  expect(screen.queryByText(/curl.*api.example.test/)).not.toBeInTheDocument();
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    '/api/content-integrations?slug=model&locale=en&exampleId=10000000-0000-4000-8000-000000000002&recipeKey=core.http',
  );
  pending.resolve(
    Response.json({
      ...examples(),
      profileKey: 'core.image-tasks',
      exampleId: '10000000-0000-4000-8000-000000000002',
      flowKey: 'image.generate',
      examples: [
        { key: 'python', language: 'Python', code: 'Actual HD request', requirements: [] },
      ],
    }),
  );
  expect(await screen.findByText('Actual HD request')).toBeVisible();
  expect(screen.getByRole('tab', { name: 'Python', selected: true })).toBeVisible();
});

test('failed integration remains inside the panel and retry restores the published code', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValue(Response.json(examples()));
  vi.stubGlobal('fetch', fetcher);
  view(null);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('tab', { name: 'cURL' })).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('no published example hides the module instead of showing Not supported', () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const { container } = view(null, []);
  expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  expect(container).toBeEmptyDOMElement();
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([false, true])(
  'code clipboard result %s reports the real browser result for literal CMS code',
  async (copied) => {
    vi.mocked(copyText).mockResolvedValue(copied);
    view();
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        copied ? 'Copied to clipboard' : 'Copy unavailable. Select the text to copy it manually.',
      ),
    );
    expect(copyText).toHaveBeenLastCalledWith('  curl "https://api.example.test"\n');
  },
);
