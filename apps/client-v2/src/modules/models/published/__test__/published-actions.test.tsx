import { screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { PublishedModelActions } from '../published-model-actions';

import { renderRuntime } from './runtime-test-fixture';
vi.mock('../../../../lib/copy-text', () => ({ copyText: vi.fn() }));
vi.mock('../../../../lib/navigation', () => ({
  usePathname: () => '/models/model-one',
  Link: ({
    locale,
    href,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { locale: string; href: string }) => (
    <a {...props} href={`/${locale}${href}`} />
  ),
}));
beforeEach(() => {
  localStorage.clear();
  window.history.replaceState({}, '', '/models/model-one');
});
const model = {
  id: '00000000-0000-4000-8000-000000000010',
  modelId: 'MiniMax-M3.1-Flash',
  name: 'MiniMax M3.1 Flash',
};

test('catalog return preserves full query and hash but refuses cross-origin or duplicate return targets', () => {
  const catalog =
    '/models?search=MiniMax&developer=OneAster&sort=updated&ids=00000000-0000-4000-8000-000000000001%2C00000000-0000-4000-8000-000000000010&page=2#results';
  window.history.replaceState({}, '', `/models/model-one?${new URLSearchParams({ catalog })}`);
  const view = renderRuntime(
    <PublishedModelActions model={model} locale="en" catalogHref="/models" />,
  );
  expect(screen.getByRole('link', { name: 'Back to model catalog' })).toHaveAttribute(
    'href',
    catalog,
  );
  view.unmount();
  window.history.replaceState(
    {},
    '',
    `/models/model-one?${new URLSearchParams({ catalog: 'https://attacker.example/models' })}`,
  );
  const other = renderRuntime(<PublishedModelActions model={model} locale="en" />);
  expect(screen.getByRole('link', { name: 'Back to model catalog' })).toHaveAttribute(
    'href',
    '/models',
  );
  other.unmount();
  window.history.replaceState(
    {},
    '',
    '/models/model-one?catalog=%2Fmodels%3Fpage%3D2&catalog=%2Fmodels%3Fpage%3D3',
  );
  renderRuntime(<PublishedModelActions model={model} locale="en" />);
  expect(screen.getByRole('link', { name: 'Back to model catalog' })).toHaveAttribute(
    'href',
    '/models',
  );
});

test('server rendering uses the explicit complete catalog return target without reading browser state', async () => {
  const { renderToString } = await import('react-dom/server');
  const { NextIntlClientProvider } = await import('next-intl');
  const { runtimeMessages } = await import('./runtime-test-fixture');
  const html = renderToString(
    <NextIntlClientProvider locale="en" messages={runtimeMessages}>
      <PublishedModelActions
        model={model}
        locale="en"
        catalogHref={'/models?search=MiniMax&page=2#results'}
      />
    </NextIntlClientProvider>,
  );
  expect(html).toContain('/models?search=MiniMax&amp;page=2#results');
  expect(html).toContain('Copy model ID');
});
