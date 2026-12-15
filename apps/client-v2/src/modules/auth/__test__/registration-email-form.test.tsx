import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { AuthForm } from '../auth-form';
import { AuthTestProvider } from './auth-test-provider';
import { createFormProps, siteStatus } from './auth-ui-test-fixtures';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function form(registrationRequest?: { current: AbortController | null }) {
  const props = {
    ...createFormProps(),
    registrationRequest,
    siteStatus: { ...siteStatus, emailVerificationRequired: true },
  };
  const view = render(
    <AuthTestProvider>
      <AuthForm mode="register" {...props} />
    </AuthTestProvider>,
  );
  return { ...view, ...props };
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function send() {
  fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
}

test('registration can submit a pasted mixed-case hex code without relying on local send history', async () => {
  const user = userEvent.setup();
  const { onSubmit } = form();
  fill('Username', 'Aster');
  fill('Password', 'private-password');
  fill('Email address', 'User+Tag@Example.test');
  await user.click(screen.getByLabelText('Verification code'));
  await user.paste(' A06e4F ');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
    username: 'Aster',
    password: 'private-password',
    emailVerification: { email: 'user+tag@example.test', code: 'a06e4f' },
  });
  expect(screen.getByLabelText('Verification code')).toHaveValue('');
});

test('requesting a code with an invalid email focuses the erroneous field without sending', () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'bad-address');
  send();
  expect(screen.getByLabelText('Email address')).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address');
  expect(fetcher).not.toHaveBeenCalled();
});

test('changing the email cancels an in-flight send and discards its success after a new request starts', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const old = Promise.withResolvers<Response>();
  const current = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise);
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'before@example.test');
  fill('Verification code', 'ab12cd');
  send();
  expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
  fill('Email address', 'after@example.test');
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(screen.getByLabelText('Verification code')).toHaveValue('');
  send();
  await act(async () => {
    old.resolve(Response.json({ ok: true, data: null }));
    await old.promise;
  });
  expect(screen.queryByText('Verification code sent.')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
  expect(fetcher.mock.calls[1][1]?.body).toBe('{"email":"after@example.test"}');
  await act(() => {
    current.resolve(Response.json({ ok: true, data: null }));
    return current.promise;
  });
  expect(await screen.findByText('Verification code sent.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send again in 60s' })).toBeDisabled();
  fill('Email address', 'third@example.test');
  expect(screen.queryByText('Verification code sent.')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
});

test.each([
  { status: 200, body: { ok: true, data: null } },
  { status: 429, body: { ok: false, error: { kind: 'rate-limited' } } },
])(
  'HTTP $status without a retry time blocks resend for the full 60 seconds',
  async ({ status, body }) => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body, { status }));
    vi.stubGlobal('fetch', fetcher);
    form();
    fill('Email address', 'one@example.test');
    await act(async () => {
      send();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('button', { name: 'Send again in 60s' })).toBeDisabled();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole('button', { name: 'Send again in 59s' })).toBeDisabled();
    await act(async () => vi.advanceTimersByTimeAsync(58_999));
    expect(screen.getByRole('button', { name: 'Send again in 1s' })).toBeDisabled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('HTTP 429 prevents early resend including after an address change, and never retries automatically', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() =>
    Promise.resolve(
      Response.json(
        {
          ok: false,
          error: { kind: 'rate-limited', retryAfterSeconds: 4 },
        },
        { status: 429 },
      ),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'one@example.test');
  await act(() => {
    send();
    return Promise.resolve();
  });
  expect(screen.getByRole('button', { name: 'Send again in 4s' })).toBeDisabled();
  fill('Email address', 'two@example.test');
  expect(screen.getByRole('button', { name: 'Send again in 4s' })).toBeDisabled();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
  await act(() => {
    send();
    return Promise.resolve();
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('network failure leaves the email editable and only retries after another click', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new Error('raw transport failure'))
    .mockResolvedValueOnce(Response.json({ ok: true, data: null }));
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'one@example.test');
  send();
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your inbox first');
  expect(screen.getByLabelText('Email address')).toHaveValue('one@example.test');
  expect(fetcher).toHaveBeenCalledOnce();
  send();
  expect(await screen.findByText('Verification code sent.')).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('unmount aborts a pending code request', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const view = form();
  fill('Email address', 'one@example.test');
  send();
  view.unmount();
  await waitFor(() => expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true));
});

test('an occupied address cannot be repeatedly sent a registration code', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        {
          ok: false,
          error: { kind: 'business', field: 'email', upstreamCode: 'registration_email_taken' },
        },
        { status: 502 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, data: null }));
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'one@example.test');
  send();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This email address is already in use. Log in to continue.',
  );
  expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
  fill('Email address', 'ONE@EXAMPLE.TEST');
  expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
  expect(fetcher).toHaveBeenCalledOnce();
  fill('Email address', 'two@example.test');
  send();
  expect(await screen.findByText('Verification code sent.')).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([0, 1000, 1243, 15_000, 30_000, 59_000, 59_999])(
  'sending to another address after %sms does not erase the first mailbox cooldown',
  async (elapsed) => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: null })));
    vi.stubGlobal('fetch', fetcher);
    form();
    for (const address of ['first@example.test', 'second@example.test']) {
      fill('Email address', address);
      await act(() => {
        send();
        return Promise.resolve();
      });
      if (address === 'first@example.test')
        await act(async () => vi.advanceTimersByTimeAsync(elapsed));
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
    fill('Email address', 'FIRST@EXAMPLE.TEST');
    expect(screen.getByRole('button', { name: /Send again in/ })).toBeDisabled();
    await act(async () => vi.advanceTimersByTimeAsync(60_000 - elapsed));
    expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test.each([true, false])(
  'navigation cancels a pending send before a late success=%s can affect the form',
  async (success) => {
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    const request = { current: null as AbortController | null };
    form(request);
    fill('Email address', 'one@example.test');
    send();
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
    expect(request.current).not.toBeNull();
    await act(() => {
      request.current?.abort();
      pending.resolve(
        Response.json(
          success ? { ok: true, data: null } : { ok: false, error: { kind: 'network' } },
        ),
      );
      return pending.promise;
    });
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.queryByText('Verification code sent.')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
  },
);

test.each([
  ['One+Alias@Example.test', 'one+alias@example.test'],
  ['İ@example.test', 'i@example.test'],
  ['ΟΣ@example.test', 'οσ@example.test'],
])(
  'an occupied mailbox stays blocked after a failed submission and equivalent edits (%s)',
  async (address, equivalent) => {
    const user = userEvent.setup();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true, data: null }));
    vi.stubGlobal('fetch', fetcher);
    const { onSubmit } = form();
    onSubmit
      .mockResolvedValueOnce({
        ok: false,
        error: { kind: 'business', field: 'email', upstreamCode: 'registration_email_taken' },
      })
      .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } });
    fill('Username', 'Aster');
    fill('Password', 'private-password');
    fill('Email address', address);
    fill('Verification code', 'ab12cd');
    const register = screen.getByRole('button', { name: 'Create account' });
    await user.click(register);
    expect(
      await screen.findByText('This email address is already in use. Log in to continue.'),
    ).toBeVisible();
    await user.click(register);
    expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
    fill('Email address', equivalent);
    expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
    expect(fetcher).not.toHaveBeenCalled();

    fill('Email address', 'new@example.test');
    send();
    expect(await screen.findByText('Verification code sent.')).toBeVisible();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test.each([
  ['Too Many Requests', 'text/plain'],
  ['{', 'application/json'],
  ['{}', 'application/json'],
])(
  'HTTP 429 with an unusable %s body still limits every address for the header duration',
  async (body, contentType) => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        new Response(body, {
          status: 429,
          headers: { 'Content-Type': contentType, 'Retry-After': '5' },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    form();
    fill('Email address', 'one@example.test');
    await act(() => {
      send();
      return Promise.resolve();
    });
    fill('Email address', 'two@example.test');
    expect(screen.getByRole('button', { name: 'Send again in 5s' })).toBeDisabled();
    expect(fetcher).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('a send with an unreadable success response prompts the user to check the inbox', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response('{', { headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'one@example.test');
  send();
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your inbox first');
  expect(fetcher).toHaveBeenCalledOnce();
});

test('a capability read failure before dispatch gives a retryable error without claiming the email may have sent', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        ok: false,
        error: { kind: 'network', upstreamCode: 'registration_send_not_started' },
      },
      { status: 503 },
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'one@example.test');
  send();
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to connect.');
  expect(screen.queryByText(/Check your inbox first/)).not.toBeInTheDocument();
});

test('a delayed countdown effect observes the expired wait instead of leaving Send code disabled', async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        ok: false,
        error: { kind: 'rate-limited', retryAfterSeconds: 1 },
      },
      { status: 429 },
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  form();
  fill('Email address', 'one@example.test');
  await act(async () => {
    send();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(started + 1001);
  });
  expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
});
