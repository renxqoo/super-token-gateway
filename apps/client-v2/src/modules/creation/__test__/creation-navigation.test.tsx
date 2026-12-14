import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { CreationNavigation } from '../creation-navigation';
import type { CreationData } from '../contract';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('../../../lib/navigation', () => ({ useRouter: () => ({ push }) }));
const models = ['first', 'second'].map((slug) => ({
  slug,
  name: `Published ${slug}`,
  summary: `Published ${slug} summary`,
  logo: null,
  badges: [],
}));
const data: CreationData = {
  kind: 'image',
  query: { kind: 'image', model: 'first', page: 2 },
  models,
  selectedModel: models[0],
  page: 2,
  hasNextPage: true,
  hasPrevPage: true,
};
function navigation(locked = false) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{ ...readPublishedTestMessages('en'), ...playgroundMessages('en') }}
    >
      <CreationNavigation data={data} locked={locked} />
    </NextIntlClientProvider>
  );
}

test('selecting a model preserves kind and pagination without submitting a generation', async () => {
  render(navigation());
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: 'Model' }));
  await user.click(screen.getByRole('option', { name: 'Published second' }));
  expect(push).toHaveBeenCalledExactlyOnceWith('/create?model=second&kind=image&page=2');
});

test('creation navigation has no model search and keeps candidate pagination directly accessible', async () => {
  render(navigation());
  expect(screen.queryByRole('searchbox', { hidden: true })).toBeNull();
  expect(screen.queryAllByText('Search models or providers', { exact: true })).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'Previous page' })).toBeVisible();
  expect(screen.getByText('Page 2', { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(push).toHaveBeenCalledExactlyOnceWith('/create?model=first&kind=image&page=3');
});

test('locking an open model panel closes it and unlocking does not reopen stale options', async () => {
  const view = render(navigation());
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: 'Model' }));
  expect(screen.getByRole('listbox')).toBeVisible();
  view.rerender(navigation(true));
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
  view.rerender(navigation());
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled();
});
