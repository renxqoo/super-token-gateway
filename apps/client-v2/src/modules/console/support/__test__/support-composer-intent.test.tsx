import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AuthError, AuthResult } from '../../../auth';
import { accountSessionStorageScope } from '../../../../lib/account-session-storage';
import { useAccountQueryScope } from '../../../../lib/query';
import { SupportComposer } from '../support-composer';
import type { SupportMutation } from '../support-contract';
import { supportHarness } from '../testing/query-harness';
import {
  actions,
  capabilities,
  key,
  mutation,
  owner,
  ticketId,
  upload,
} from '../testing/support-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => {
    const current = useAccountQueryScope().owner;
    if (!current) throw new Error('No composer owner');
    return current;
  },
  useConsoleErrorRecovery: () => {},
}));

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const title = 'Unknown original submission';
const content = 'This original request may already have been accepted by Core.';
const originError: AuthError = {
  kind: 'forbidden',
  httpStatus: 403,
  upstreamCode: 'origin_denied',
};

async function setup(id?: string) {
  const port = actions();
  const onSuccess = vi.fn();
  const onReject = vi.fn();
  const harness = supportHarness();
  const { Provider } = harness;
  const view = render(
    <Provider>
      <SupportComposer
        capabilities={{
          ...capabilities,
          types: [...capabilities.types],
          statuses: [...capabilities.statuses],
        }}
        actions={port}
        ticketId={id}
        onSuccess={onSuccess}
        onReject={onReject}
      />
    </Provider>,
  );
  const submitName = id ? 'Send reply' : 'Submit ticket';
  const contentLabel = id ? 'Reply' : 'Description';
  await waitFor(() => expect(screen.getByRole('button', { name: submitName })).toBeEnabled());
  if (!id) fireEvent.change(screen.getByLabelText('Subject'), { target: { value: title } });
  fireEvent.change(screen.getByRole('textbox', { name: contentLabel }), {
    target: { value: content },
  });
  return {
    port,
    onSuccess,
    onReject,
    view,
    ...harness,
    submitName,
    contentLabel,
    storageKey: `${accountSessionStorageScope(owner)}support:user:${id ?? 'new'}`,
  };
}

async function attachScreenshot() {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true, data: upload })));
  fireEvent.change(screen.getByLabelText('Screenshots', { selector: 'input' }), {
    target: { files: [new File(['image'], 'original.png', { type: 'image/png' })] },
  });
  await screen.findByRole('button', { name: /^Remove screenshot/ });
}

const uncertainOutcomes: AuthError[] = [
  { kind: 'network' },
  { kind: 'timeout' },
  { kind: 'invalid-response' },
];

test.each(
  (['create', 'reply'] as const).flatMap((command) =>
    uncertainOutcomes.map((failure) => ({ command, failure })),
  ),
)(
  'a $command with $failure.kind survives a later Origin denial with its original UUID, body and screenshot',
  async ({ command, failure }) => {
    const form = await setup(command === 'reply' ? ticketId : undefined);
    const operation = vi.mocked(form.port[command]);
    operation
      .mockResolvedValueOnce({ ok: false, error: failure })
      .mockResolvedValueOnce({ ok: false, error: originError })
      .mockResolvedValueOnce({ ok: true, data: { ...mutation, reused: true } });
    await attachScreenshot();
    fireEvent.click(screen.getByRole('button', { name: form.submitName }));
    await screen.findByRole('button', { name: 'Retry original submission' });
    const saved = sessionStorage.getItem(form.storageKey);
    expect(saved).not.toBeNull();
    const original: unknown = JSON.parse(saved ?? 'null');
    expect(original).toEqual({
      key: expect.any(String),
      input:
        command === 'reply'
          ? { content, attachment_ids: [upload.id] }
          : { type: 'other', title, description: content, attachment_ids: [upload.id] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry original submission' }));
    expect(await screen.findByText(/not allowed/)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByRole('button', {
          name: /^(Retry original submission|Submit ticket|Send reply)$/,
        }),
      ).toBeEnabled(),
    );
    const afterDenial = sessionStorage.getItem(form.storageKey);
    const frozenAfterDenial = screen
      .getByRole('textbox', { name: form.contentLabel })
      .closest('fieldset')?.disabled;
    expect(screen.getByRole('textbox', { name: form.contentLabel })).toHaveValue(content);
    expect(form.onReject).toHaveBeenLastCalledWith(originError);
    expect(operation).toHaveBeenCalledTimes(2);
    fireEvent.click(
      screen.getByRole('button', {
        name: /^(Retry original submission|Submit ticket|Send reply)$/,
      }),
    );
    await waitFor(() => expect(form.onSuccess).toHaveBeenCalledOnce());
    expect({
      afterDenial,
      frozenAfterDenial,
      attempts: operation.mock.calls.map((args) => args.at(-1)),
    }).toEqual({
      afterDenial: saved,
      frozenAfterDenial: true,
      attempts: [original, original, original],
    });
    expect(sessionStorage.getItem(form.storageKey)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
    expect(screen.queryByText('original.png')).toBeNull();
  },
);

test.each<AuthError>([
  { kind: 'validation', httpStatus: 400, upstreamCode: 'support_sensitive_content' },
  { kind: 'business', httpStatus: 409, upstreamCode: 'support_attachment_unavailable' },
])(
  'a confirmed $kind failure unlocks the original draft for a new edited submission',
  async (error) => {
    const form = await setup();
    const operation = vi.mocked(form.port.create);
    operation
      .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
      .mockResolvedValueOnce({ ok: false, error });
    fireEvent.click(screen.getByRole('button', { name: form.submitName }));
    await screen.findByRole('button', { name: 'Retry original submission' });
    const [[original]] = operation.mock.calls;
    fireEvent.click(screen.getByRole('button', { name: 'Retry original submission' }));
    await screen.findByRole('alert');
    await waitFor(() => expect(screen.getByLabelText('Description')).toBeEnabled());
    expect(sessionStorage.getItem(form.storageKey)).toBeNull();
    expect(screen.getByLabelText('Description')).toHaveValue(content);
    const edited = 'This corrected support request is a separate explicit submission.';
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: form.submitName }));
    await waitFor(() => expect(form.onSuccess).toHaveBeenCalledOnce());
    expect(operation).toHaveBeenCalledTimes(3);
    const [, , [next]] = operation.mock.calls;
    expect(next.key).not.toBe(original.key);
    expect(next.input).toEqual({ type: 'other', title, description: edited, attachment_ids: [] });
  },
);

test.each(['unauthenticated', 'session-changed'] as const)(
  'a %s submission still preserves the original intent and reports the identity rejection',
  async (kind) => {
    const form = await setup();
    vi.mocked(form.port.create).mockResolvedValue({ ok: false, error: { kind } });
    fireEvent.click(screen.getByRole('button', { name: form.submitName }));
    await waitFor(() => expect(form.onReject).toHaveBeenCalledExactlyOnceWith({ kind }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry original submission' })).toBeEnabled(),
    );
    expect(JSON.parse(sessionStorage.getItem(form.storageKey) ?? 'null')).toEqual(
      vi.mocked(form.port.create).mock.calls[0][0],
    );
    expect(screen.getByLabelText('Description')).toBeDisabled();
    expect(form.port.create).toHaveBeenCalledOnce();
    expect(form.onSuccess).not.toHaveBeenCalled();
  },
);

test('a late Origin denial from the previous issuer cannot change a new issuer intent with the same account id', async () => {
  const form = await setup();
  const pending = Promise.withResolvers<AuthResult<SupportMutation>>();
  vi.mocked(form.port.create).mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: form.submitName }));
  expect(form.port.create).toHaveBeenCalledOnce();
  const nextOwner = { ...owner, issuer: '00000000-0000-4000-8000-000000000099' };
  const nextKey = `${accountSessionStorageScope(nextOwner)}support:user:new`;
  const nextIntent = {
    key,
    input: {
      type: 'other',
      title: 'Next issuer request',
      description: 'Keep the next issuer submission isolated from the previous issuer.',
      attachment_ids: [upload.id],
    },
  };
  const saved = JSON.stringify(nextIntent);
  sessionStorage.setItem(nextKey, saved);
  act(() => form.source.change({ status: 'authenticated', owner: nextOwner, revision: 1 }));
  await waitFor(() => expect(screen.getByLabelText('Subject')).toHaveValue('Next issuer request'));
  await act(async () => {
    pending.resolve({ ok: false, error: originError });
    await pending.promise;
  });
  expect(sessionStorage.getItem(nextKey)).toBe(saved);
  expect(screen.getByLabelText('Description')).toHaveValue(nextIntent.input.description);
  expect(screen.getByLabelText('Description')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Retry original submission' })).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(form.onReject).not.toHaveBeenCalled();
  expect(form.onSuccess).not.toHaveBeenCalled();
  expect(form.port.create).toHaveBeenCalledOnce();
});

test('an unmounted composer cannot clear a replacement intent when its old request completes', async () => {
  const form = await setup();
  const pending = Promise.withResolvers<AuthResult<SupportMutation>>();
  vi.mocked(form.port.create).mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: form.submitName }));
  expect(form.port.create).toHaveBeenCalledOnce();
  form.view.unmount();
  const replacement = JSON.stringify({
    key,
    input: { type: 'other', title, description: content, attachment_ids: [upload.id] },
  });
  sessionStorage.setItem(form.storageKey, replacement);
  await act(async () => {
    pending.resolve({ ok: true, data: mutation });
    await pending.promise;
  });
  expect(sessionStorage.getItem(form.storageKey)).toBe(replacement);
  expect(form.onSuccess).not.toHaveBeenCalled();
  expect(form.onReject).not.toHaveBeenCalled();
});

test('normal in-flight reply does not flash the pending intent warning banner or retry button', async () => {
  const form = await setup(ticketId);
  const pending = Promise.withResolvers<AuthResult<SupportMutation>>();
  vi.mocked(form.port.reply).mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
  expect(screen.queryByText(/previous submission is awaiting confirmation/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start a new submission' })).toBeNull();
  expect(sessionStorage.getItem(form.storageKey)).not.toBeNull();
  await act(async () => {
    pending.resolve({ ok: true, data: mutation });
    await pending.promise;
  });
  expect(form.onSuccess).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem(form.storageKey)).toBeNull();
});
