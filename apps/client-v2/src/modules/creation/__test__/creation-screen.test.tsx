import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { CreationScreen } from '../creation-screen';
import type { CreationData } from '../index';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { PlaygroundQueryTestProvider } from '../../playground/testing';

vi.mock('../../auth', () => ({
  useAuth: () => ({
    user: { id: '42', issuer: 'https://core.example' },
    status: 'authenticated',
    revision: 0,
  }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/create',
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
afterEach(() => vi.unstubAllGlobals());
function data(slug: string): CreationData {
  return {
    kind: 'image',
    query: { page: 1 },
    models: [{ slug, name: slug, summary: '', logo: null, badges: [] }],
    selectedModel: { slug, name: slug, summary: '', logo: null, badges: [] },
    page: 1,
    hasNextPage: false,
    hasPrevPage: false,
    studio: {
      model: { id: 'same-core-model', slug, name: slug, locale: 'en' },
      examples: [],
      capabilities: {
        kind: 'image',
        modelId: 'same-core-model',
        text: true,
        references: 0,
        minPrompt: 1,
        maxPrompt: 1000,
        specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
      },
    },
  };
}
function page(slug: string) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...readPublishedTestMessages('en'),
        ...playgroundMessages('en'),
        creation: creationMessages,
      }}
    >
      <CreationScreen data={data(slug)} />
    </NextIntlClientProvider>
  );
}
test('switching between published slugs sharing a Core model clears the old scope and submits with the newly selected slug', async () => {
  sessionStorage.clear();
  const posts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Expected generation JSON');
        posts.push(JSON.parse(init.body));
        return Promise.resolve(new Response(null, { status: 400 }));
      }
      return Promise.resolve(Response.json({ model: 'same-core-model' }));
    }),
  );
  const view = render(page('old-publication'), { wrapper: PlaygroundQueryTestProvider });
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Old private draft' },
  });
  view.rerender(page('new-publication'));
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue('');
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'New submitted draft' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({
    modelSlug: 'new-publication',
    expectedModelId: 'same-core-model',
    prompt: 'New submitted draft',
  });
});
