import { checkoutFor, quotedCheckout } from './checkout-controls';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { mockCheckoutTab } from './payment-tab-fixture';
import {
  createdCheckout,
  previewData,
  stripeActions,
  stripeCapabilities,
} from './stripe-ui-fixtures';
import { StripeTopupHarness } from './topup-harness';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
});

function display() {
  const api = stripeActions();
  const content = (initial = stripeCapabilities) => (
    <ConsoleTestProvider>
      <StripeTopupHarness
        actions={api}
        initial={{ ok: true, data: initial }}
        scope="wechat-confirmation"
      />
    </ConsoleTestProvider>
  );
  const { rerender } = render(content());
  return {
    ...api,
    updateCapabilities: () => rerender(content({ ...stripeCapabilities, minQuantity: 2 })),
  };
}

test('WeChat is disabled until the current amount receives an HKD quote', async () => {
  const api = display();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockImplementation((input) =>
    input.wechat ? pending.promise : Promise.resolve({ ok: true, data: previewData(input) }),
  );
  await userEvent.click(screen.getByRole('button', { name: '$10' }));
  const method = checkoutFor('wechat');
  expect(method).toBeDisabled();
  fireEvent.click(method);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(() =>
    expect(api.preview).toHaveBeenCalledWith(
      expect.objectContaining({ wechat: true, amountUsdCents: '1000' }),
    ),
  );
  const data = previewData({ amountUsdCents: '1000', payCurrency: 'usdttrc20' });
  if (!data.methods.stripe?.ok) throw new Error('Expected a Stripe fixture');
  data.methods.stripe.data.checkoutRequest.expected_checkout_amount_minor = '7833';
  await act(async () => {
    pending.resolve({ ok: true, data });
    await pending.promise;
  });
  await waitFor(() => expect(method).toBeEnabled());
  await userEvent.click(method);
  expect(within(await screen.findByRole('dialog')).getByText('HKD 78.33')).toBeVisible();
  expect(api.create).not.toHaveBeenCalled();
});

test('a WeChat creation conflict keeps keyboard focus in the dialog and automatically refreshes the quote and requires another confirmation', async () => {
  const api = display();
  const tab = mockCheckoutTab();
  const refreshed = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  let requoting = false;
  api.preview.mockImplementation((input) =>
    input.wechat && requoting
      ? refreshed.promise
      : Promise.resolve({ ok: true, data: previewData(input) }),
  );
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.create>>>();
  api.create.mockReturnValueOnce(pending.promise);
  api.create.mockResolvedValueOnce({
    ok: true,
    data: createdCheckout(10, { checkoutHkdMinor: '7841' }),
  });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '$10' }));
  const method = await quotedCheckout('wechat', 'Amount (USD) $10.00 Expected 1,000 credits');
  await user.click(method);
  const first = await screen.findByRole('dialog');
  expect(await within(first).findByText('HKD 78.33')).toBeVisible();
  expect(within(first).getByText('Principal $10.00 · Expected 1,000 credits')).toBeVisible();
  expect(api.create).not.toHaveBeenCalled();
  const confirm = within(first).getByRole('button', { name: 'Confirm and go to payment' });
  confirm.focus();
  await user.keyboard('{Enter}');
  expect(within(first).getByRole('button', { name: 'Close' })).toBeDisabled();
  requoting = true;
  await act(async () => {
    pending.resolve({
      ok: false,
      error: { kind: 'business', httpStatus: 409, upstreamCode: 'preview_changed' },
    });
    await pending.promise;
  });
  await within(first).findByRole('status', { name: 'Loading preview…' });
  expect(within(first).queryByText('HKD 78.33')).not.toBeInTheDocument();
  expect(within(first).queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
  expect(confirm).toHaveFocus();
  expect(confirm).toHaveAttribute('aria-disabled', 'true');
  await user.keyboard('{Enter}');
  expect(api.create).toHaveBeenCalledExactlyOnceWith({
    amount: 10,
    payment_method: 'stripe',
    expected_checkout_amount_minor: '7833',
  });
  expect(tab.replace).not.toHaveBeenCalled();
  const data = previewData({ amountUsdCents: '1000', payCurrency: 'usdttrc20', wechat: true });
  if (!data.methods.stripe?.ok) throw new Error('Expected a Stripe fixture');
  data.methods.stripe.data.checkoutRequest.expected_checkout_amount_minor = '7841';
  refreshed.resolve({ ok: true, data });
  expect(await within(first).findByText('HKD 78.41')).toBeVisible();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(
    api.preview.mock.calls.filter(([input]) => input.wechat).map(([input]) => input.amountUsdCents),
  ).toEqual(['1000', '1000']);
  await user.keyboard('{Enter}');
  await waitFor(() => expect(tab.replace).toHaveBeenCalledOnce());
  expect(api.create).toHaveBeenNthCalledWith(2, {
    amount: 10,
    payment_method: 'stripe',
    expected_checkout_amount_minor: '7841',
  });
});

test('a WeChat quote conflict is retried before the entry becomes selectable', async () => {
  const api = display();
  let previousQuote = false;
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    const { stripe } = data.methods;
    if (input.wechat && stripe?.ok) {
      if (!previousQuote) {
        previousQuote = true;
        return Promise.resolve({
          ok: false,
          error: { kind: 'business', httpStatus: 409, upstreamCode: 'preview_changed' },
        });
      }
      stripe.data.checkoutRequest.expected_checkout_amount_minor = '7833';
    }
    return Promise.resolve({ ok: true, data });
  });
  await userEvent.click(screen.getByRole('button', { name: '$10' }));
  await userEvent.click(await readyWeChat());
  const dialog = await screen.findByRole('dialog');
  expect(api.preview.mock.calls.filter(([input]) => input.wechat)).toHaveLength(2);
  expect(await within(dialog).findByText('HKD 78.33')).toBeVisible();
  expect(api.create).not.toHaveBeenCalled();
  expect(window.open).not.toHaveBeenCalled();
});

test('a capability refresh retains the WeChat dialog and invalidates the old quote', async () => {
  const api = display();
  mockWeChatQuote(api);
  await userEvent.click(screen.getByRole('button', { name: '$10' }));
  await userEvent.click(await readyWeChat());
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('HKD 78.33')).toBeVisible();
  mockWeChatQuote(api, '7841');
  api.updateCapabilities();
  expect(dialog.queryByText('HKD 78.33')).not.toBeInTheDocument();
  expect(await dialog.findByText('HKD 78.41')).toBeVisible();
  expect(api.create).not.toHaveBeenCalled();
});

test('Escape restores focus to the editable amount while the checkout is disabled for capability refresh', async () => {
  const api = display();
  mockWeChatQuote(api);
  await userEvent.click(screen.getByRole('button', { name: '$10' }));
  const method = await readyWeChat();
  await userEvent.click(method);
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('HKD 78.33')).toBeVisible();
  const pending = Promise.withResolvers<Response>();
  const capabilityRead = vi.fn(() => pending.promise);
  const fetcher = vi.mocked(globalThis.fetch);
  const previous = fetcher.getMockImplementation();
  if (!previous) throw new Error('Expected a payment fetch fixture');
  fetcher.mockImplementation((url, init) =>
    url === '/api/console/billing/stripe/capabilities' ? capabilityRead() : previous(url, init),
  );
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300001);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(capabilityRead).toHaveBeenCalledOnce());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());
    expect(api.create).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      pending.resolve(Response.json({ ok: true, data: stripeCapabilities }));
      await pending.promise;
    });
  }
});

test('a blocked popup after an automatic WeChat re-quote says the tab could not be opened', async () => {
  const api = display();
  const { popup } = mockCheckoutTab();
  mockWeChatQuote(api);
  api.create.mockResolvedValueOnce({
    ok: false,
    error: { kind: 'business', httpStatus: 409, upstreamCode: 'preview_changed' },
  });
  await userEvent.click(screen.getByRole('button', { name: '$10' }));
  await userEvent.click(await readyWeChat());
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('HKD 78.33')).toBeVisible();
  mockWeChatQuote(api, '7841');
  await userEvent.click(dialog.getByRole('button', { name: 'Confirm and go to payment' }));
  expect(await dialog.findByText('HKD 78.41')).toBeVisible();
  popup.mockReturnValueOnce(null);
  await userEvent.click(dialog.getByRole('button', { name: 'Confirm and go to payment' }));
  expect(await screen.findByText(/The payment tab could not be opened/)).toBeVisible();
  expect(api.create).toHaveBeenCalledOnce();
});

function mockWeChatQuote(api: ReturnType<typeof display>, minor = '7833') {
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    const { stripe } = data.methods;
    if (input.wechat && stripe?.ok)
      stripe.data.checkoutRequest.expected_checkout_amount_minor = minor;
    return Promise.resolve({ ok: true, data });
  });
}

test('an English WeChat quote shows the localized amount error for a price rule rejection', async () => {
  const api = display();
  const upstreamMessage = '充值金额须为 US$3.00 的整数倍。';
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    if (input.wechat)
      data.methods.stripe = {
        ok: false,
        error: {
          kind: 'business',
          httpStatus: 400,
          upstreamCode: 'topup_amount_step_invalid',
          message: upstreamMessage,
          previewAmountLimits: { provider: 'stripe', step: '300', minimum: null, maximum: null },
        },
      };
    return Promise.resolve({ ok: true, data });
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
    target: { value: '10' },
  });
  const amountField = screen.getByRole('textbox', { name: 'Amount (USD)' }).parentElement;
  if (!amountField) throw new Error('Missing amount field');
  const feedback = await within(amountField).findByRole('alert');
  expect(feedback).toHaveTextContent('Review the amount and try the original request again.');
  expect(screen.queryByText(upstreamMessage)).not.toBeInTheDocument();
  await waitFor(() => expect(checkoutFor('card')).toBeEnabled());
  const method = checkoutFor('wechat');
  expect(method).toBeDisabled();
  await userEvent.click(method);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});

test('a working WeChat quote remains available when the ordinary Stripe preview fails and can be dismissed by keyboard', async () => {
  const api = display();
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    const { stripe } = data.methods;
    if (input.wechat && stripe?.ok)
      stripe.data.checkoutRequest.expected_checkout_amount_minor = '7833';
    else data.methods.stripe = { ok: false, error: { kind: 'network' } };
    return Promise.resolve({ ok: true, data });
  });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '$10' }));
  const card = checkoutFor('card');
  await waitFor(() => expect(card).toHaveAccessibleDescription('Preview unavailable'));
  expect(card).toBeDisabled();
  const wechat = checkoutFor('wechat');
  wechat.focus();
  await user.keyboard('{Enter}');
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('HKD 78.33')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(() => expect(wechat).toHaveFocus());
  expect(window.open).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});

async function readyWeChat() {
  const method = checkoutFor('wechat');
  await waitFor(() => expect(method).toBeEnabled());
  return method;
}

test('Escape returns focus to the amount input while a WeChat conflict is re-quoting', async () => {
  const api = display();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '$10' }));
  const method = await readyWeChat();
  await user.click(method);
  const dialog = within(await screen.findByRole('dialog'));
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockImplementation((input) =>
    input.wechat ? pending.promise : Promise.resolve({ ok: true, data: previewData(input) }),
  );
  api.create.mockResolvedValueOnce({
    ok: false,
    error: { kind: 'business', httpStatus: 409, upstreamCode: 'preview_changed' },
  });
  await user.click(dialog.getByRole('button', { name: 'Confirm and go to payment' }));
  await dialog.findByRole('status', { name: 'Loading preview…' });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toHaveFocus());
  expect(method).toBeDisabled();
  expect(api.create).toHaveBeenCalledOnce();
  pending.resolve({ ok: false, error: { kind: 'network' } });
});
