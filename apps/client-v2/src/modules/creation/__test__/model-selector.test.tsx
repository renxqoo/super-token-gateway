import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import type { CreationModel } from '../contract';
import { ModelSelector } from '../model-selector';

const first: CreationModel = {
  slug: 'published-first',
  name: 'Published first model',
  summary: 'The published first description.',
  logo: 'https://cms.example/first.png',
  badges: [{ kind: 'new', label: 'New' }],
};
const second: CreationModel = {
  slug: 'published-second',
  name: 'Published second model',
  summary: 'The published second description.',
  logo: null,
  badges: [{ kind: 'hot', label: 'Hot' }],
};
function selector({
  models = [first, second],
  selected = first,
  disabled = false,
  onSelect = vi.fn(),
}: {
  models?: CreationModel[];
  selected?: CreationModel | null;
  disabled?: boolean;
  onSelect?: (slug: string) => void;
} = {}) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{ ...readPublishedTestMessages('en'), ...playgroundMessages('en') }}
    >
      <ModelSelector {...{ models, selected, disabled, onSelect }} />
    </NextIntlClientProvider>
  );
}

test('opening the model panel keeps the current model until a new one is selected', async () => {
  const onSelect = vi.fn();
  render(selector({ onSelect }));
  const user = userEvent.setup();
  const trigger = screen.getByRole('combobox', { name: 'Model' });
  expect(trigger).toHaveTextContent(first.name);
  await user.click(trigger);
  const selected = screen.getByRole('option', { name: first.name });
  expect(selected).toHaveAttribute('aria-selected', 'true');
  expect(onSelect).not.toHaveBeenCalled();
  await user.click(screen.getByRole('option', { name: second.name }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(second.slug);
  expect(screen.queryByRole('listbox')).toBeNull();
});

test('a selected deep link remains available outside the candidate page and keyboard dismissal restores focus', async () => {
  const onSelect = vi.fn();
  render(selector({ models: [second], selected: first, onSelect }));
  const user = userEvent.setup();
  const trigger = screen.getByRole('combobox', { name: 'Model' });
  trigger.focus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getAllByRole('option')).toHaveLength(2);
  expect(screen.getByRole('option', { name: first.name })).toHaveAttribute('aria-selected', 'true');
  await user.keyboard('{Escape}');
  expect(trigger).toHaveFocus();
  expect(onSelect).not.toHaveBeenCalled();
  await user.keyboard('{ArrowDown}{End}{Enter}');
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(second.slug);
});

test('locked or empty model selectors cannot open an actionable panel', async () => {
  const onSelect = vi.fn();
  const view = render(selector({ disabled: true, onSelect }));
  const trigger = screen.getByRole('combobox', { name: 'Model' });
  expect(trigger).toBeDisabled();
  await userEvent.click(trigger);
  expect(screen.queryByRole('listbox')).toBeNull();
  view.rerender(selector({ models: [], selected: null, onSelect }));
  expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
  expect(onSelect).not.toHaveBeenCalled();
});
