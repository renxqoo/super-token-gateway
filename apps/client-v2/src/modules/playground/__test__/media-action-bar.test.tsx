import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, type ComponentProps } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { MediaActionBar } from '../media-action-bar';

function show(overrides: Partial<ComponentProps<typeof MediaActionBar>> = {}) {
  const onReset = vi.fn();
  const stop = vi.fn();
  const onSubmit = vi.fn();
  render(
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        creation: creationMessages,
        mediaStudio: { state: { submitting: 'Submitting' } },
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <MediaActionBar
          errorId="generation-error"
          request={{ pending: false, stop }}
          amount="1.5 credits"
          canSubmit
          checking={false}
          submit={createRef<HTMLButtonElement>()}
          onReset={onReset}
          onResume={null}
          onDiscard={vi.fn()}
          showTopUp={false}
          {...overrides}
        />
      </form>
    </NextIntlClientProvider>,
  );
  return { onReset, stop, onSubmit };
}

test.each([false, true])(
  'creation=%s shows the estimate inside Generate, keeps top-up out of model details and clears without submitting',
  async (creation) => {
    const { onReset, onSubmit } = show({ creation, showTopUp: true });
    expect(screen.queryByRole('link', { name: 'Top up' }) !== null).toBe(creation);
    const generate = screen.getByRole('button', { name: /^Generate/ });
    expect(generate).toHaveAccessibleName('Generate 1.5 credits');
    expect(within(generate).getByText('1.5 credits')).toBeVisible();
    const estimate = screen.queryByText('Estimated cost', { exact: true });
    if (creation) expect(estimate).toBeVisible();
    else expect(estimate).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Reset form' }));
    expect(onReset).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(generate);
    expect(onSubmit).toHaveBeenCalledOnce();
  },
);

test('Studio shows unavailable pricing above Generate while keeping the action usable', () => {
  show({ creation: true, amount: null });
  const generate = screen.getByRole('button', { name: /^Generate/ });
  expect(screen.getByText('Estimated cost')).toBeVisible();
  expect(screen.getByText('Cost estimate unavailable')).toBeVisible();
  expect(generate).toHaveAccessibleName('Generate');
  expect(generate).toBeEnabled();
});

test('a pending creation keeps its estimate visible and allows clearing the next draft without stopping the task', async () => {
  const stop = vi.fn();
  const { onReset, onSubmit } = show({
    creation: true,
    submitting: true,
    request: { pending: true, stop },
  });
  const generate = screen.getByRole('button', { name: /^Submitting/ });
  expect(generate).toBeDisabled();
  expect(generate).toHaveAttribute('aria-busy', 'true');
  expect(within(generate).getByText('1.5 credits')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Reset form' }));
  expect(onReset).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

test('the detail workspace keeps Stop waiting as a separate action from generation submission', async () => {
  const stop = vi.fn();
  const { onSubmit } = show({ request: { pending: true, stop } });
  await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }));
  expect(stop).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
});

test('checking availability keeps Generate disabled with its estimate and busy feedback', () => {
  show({ checking: true });
  const generate = screen.getByRole('button', { name: /^Checking/ });
  expect(generate).toBeDisabled();
  expect(generate).toHaveAttribute('aria-busy', 'true');
  expect(within(generate).getByText('1.5 credits')).toBeVisible();
});
