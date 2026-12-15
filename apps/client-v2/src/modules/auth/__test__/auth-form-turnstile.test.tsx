import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { AuthForm } from '../auth-form';
import type { AuthTurnstileApi, AuthTurnstileOptions } from '../load-auth-turnstile';
import { AuthTestProvider } from './auth-test-provider';
import { createFormProps, siteStatus } from './auth-ui-test-fixtures';

function fixture(mode: 'login' | 'register' = 'login') {
  const options: AuthTurnstileOptions[] = [];
  const api: AuthTurnstileApi = {
    render: vi.fn((_, configuration) => {
      options.push(configuration);
      return `widget-${options.length}`;
    }),
    remove: vi.fn(),
  };
  window.turnstile = api;
  const props = createFormProps();
  const view = render(
    <AuthTestProvider>
      <AuthForm
        {...props}
        mode={mode}
        siteStatus={{ ...siteStatus, turnstile: { siteKey: 'public-key' } }}
      />
    </AuthTestProvider>,
  );
  const button = () =>
    screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' });
  return { ...view, props, options, api, button };
}

async function fillCredentials() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Username'), 'aster');
  await user.type(screen.getByLabelText('Password'), 'private-password');
  return user;
}

afterEach(() => {
  delete window.turnstile;
  document.querySelectorAll('script[data-auth-turnstile]').forEach((script) => script.remove());
  vi.useRealTimers();
});

test.each(['login', 'register'] as const)(
  '%s is blocked until verification succeeds, including Enter submission',
  async (mode) => {
    const form = fixture(mode);
    await waitFor(() => expect(form.options).toHaveLength(1));
    const user = await fillCredentials();
    expect(form.button()).toBeDisabled();
    expect(screen.getByLabelText('Username')).toBeEnabled();
    await user.type(screen.getByLabelText('Password'), '{Enter}');
    fireEvent.submit(screen.getByRole('form'));
    expect(form.props.onSubmit).not.toHaveBeenCalled();
    expect(form.options[0]).toMatchObject({
      sitekey: 'public-key',
      action: mode,
      language: 'en',
      'response-field': false,
    });
    act(() => form.options[0].callback('verified-token'));
    expect(form.button()).toBeEnabled();
    expect(form.props.onSubmit).not.toHaveBeenCalled();
    await user.click(form.button());
    expect(form.props.onSubmit).toHaveBeenCalledExactlyOnceWith({
      username: 'aster',
      password: 'private-password',
      turnstileToken: 'verified-token',
    });
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(
      screen.getByRole('button', { name: mode === 'login' ? 'Logging in…' : 'Creating account…' }),
    ).toBeDisabled();
  },
);

test('browser field validation does not discard a completed verification', async () => {
  const form = fixture();
  await waitFor(() => expect(form.options).toHaveLength(1));
  act(() => form.options[0].callback('retained-token'));
  fireEvent.click(form.button());
  expect(form.props.onSubmit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Username')).toHaveFocus();
  const user = await fillCredentials();
  await user.click(form.button());
  expect(form.options).toHaveLength(1);
  expect(form.props.onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({ turnstileToken: 'retained-token' }),
  );
});

test.each(['expired-callback', 'timeout-callback'] as const)(
  '%s blocks submission and starts a fresh verification',
  async (event) => {
    const form = fixture();
    await waitFor(() => expect(form.options).toHaveLength(1));
    act(() => form.options[0].callback('old-token'));
    expect(form.button()).toBeEnabled();
    act(() => form.options[0][event]());
    expect(form.button()).toBeDisabled();
    await waitFor(() => expect(form.options).toHaveLength(2));
    expect(form.api.remove).toHaveBeenCalledWith('widget-1');
    act(() => form.options[0].callback('late-token'));
    expect(form.button()).toBeDisabled();
    act(() => form.options[1].callback('fresh-token'));
    expect(form.button()).toBeEnabled();
  },
);

test.each(['error-callback', 'unsupported-callback'] as const)(
  '%s clears verification and provides a working retry',
  async (event) => {
    const form = fixture();
    await waitFor(() => expect(form.options).toHaveLength(1));
    act(() => form.options[0].callback('old-token'));
    act(() => form.options[0][event]());
    expect(form.button()).toBeDisabled();
    expect(screen.getByRole('alert')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(form.options).toHaveLength(2));
    act(() => form.options[1].callback('fresh-token'));
    expect(form.button()).toBeEnabled();
  },
);

test.each(['business', 'network', 'verification'] as const)(
  '%s submission failure preserves credentials and requires a new token',
  async (failure) => {
    const form = fixture();
    if (failure === 'network') form.props.onSubmit.mockRejectedValue(new Error('offline'));
    else
      form.props.onSubmit.mockResolvedValue({
        ok: false,
        error:
          failure === 'verification'
            ? { kind: 'validation', field: 'turnstile' }
            : { kind: 'business', message: 'Wrong password.' },
      });
    await waitFor(() => expect(form.options).toHaveLength(1));
    const user = await fillCredentials();
    act(() => form.options[0].callback('used-token'));
    await user.click(form.button());
    await waitFor(() => expect(form.options).toHaveLength(2));
    expect(form.button()).toBeDisabled();
    expect(screen.getByLabelText('Username')).toHaveValue('aster');
    expect(screen.getByLabelText('Password')).toHaveValue('private-password');
    expect(screen.getByRole('alert')).toBeVisible();
    act(() => form.options[0].callback('stale-token'));
    fireEvent.submit(screen.getByRole('form'));
    expect(form.props.onSubmit).toHaveBeenCalledOnce();
    act(() => form.options[1].callback('replacement-token'));
    expect(form.button()).toBeEnabled();
    if (failure === 'verification') expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  },
);

test('an expired token cannot submit without an iframe callback or an application expiry timer', async () => {
  const form = fixture();
  await waitFor(() => expect(form.options).toHaveLength(1));
  await fillCredentials();
  vi.useFakeTimers();
  act(() => form.options[0].callback('short-lived-token'));
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300000);
  });
  fireEvent.submit(screen.getByRole('form'));
  expect(form.props.onSubmit).not.toHaveBeenCalled();
  expect(form.button()).toBeDisabled();
  await act(async () => {
    await Promise.resolve();
  });
  expect(form.options).toHaveLength(2);
  form.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('returning to a visible page refreshes an expired token without an application timer', async () => {
  const form = fixture();
  await waitFor(() => expect(form.options).toHaveLength(1));
  vi.useFakeTimers();
  act(() => form.options[0].callback('short-lived-token'));
  vi.setSystemTime(Date.now() + 300000);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(form.button()).toBeDisabled();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(form.options).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});

test('unmount removes the widget and ignores all late callbacks', async () => {
  const form = fixture();
  await waitFor(() => expect(form.options).toHaveLength(1));
  form.unmount();
  expect(form.api.remove).toHaveBeenCalledWith('widget-1');
  act(() => {
    form.options[0].callback('late-token');
    form.options[0]['expired-callback']();
    form.options[0]['error-callback']();
  });
  expect(form.options).toHaveLength(1);
  expect(form.props.onSubmit).not.toHaveBeenCalled();
});

test('script loading errors keep the button blocked and retry reloads the official script', async () => {
  const form = fixture();
  form.unmount();
  delete window.turnstile;
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    for (const node of nodes) if (node instanceof HTMLScriptElement) node.type = 'text/plain';
    append(...nodes);
  });
  render(
    <AuthTestProvider>
      <AuthForm
        mode="login"
        {...form.props}
        siteStatus={{ ...siteStatus, turnstile: { siteKey: 'public-key' } }}
      />
    </AuthTestProvider>,
  );
  const script = document.querySelector<HTMLScriptElement>('script[data-auth-turnstile]');
  if (!script) throw new Error('Missing verification script');
  expect(script.src).toBe('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
  await act(async () => {
    script.dispatchEvent(new Event('error'));
    await Promise.resolve();
  });
  expect(screen.getByRole('button', { name: 'Log in' })).toBeDisabled();
  expect(screen.getByRole('alert')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  window.turnstile = form.api;
  const replacement = document.querySelector('script[data-auth-turnstile]');
  if (!replacement) throw new Error('Missing replacement verification script');
  expect(replacement).not.toBe(script);
  await act(async () => {
    replacement.dispatchEvent(new Event('load'));
    await Promise.resolve();
  });
  const configuration = form.options.at(-1);
  if (!configuration) throw new Error('Missing verification options');
  act(() => configuration.callback('new-token'));
  expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
});
