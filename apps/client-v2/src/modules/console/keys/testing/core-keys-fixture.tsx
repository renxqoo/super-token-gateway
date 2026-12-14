import { useLayoutEffect, useState } from 'react';
import { AccountQueryProvider, QueryFocusBridge } from '../../../../lib/query';
import type { KeysQuery, KeyModelOption } from '../core-keys-contract';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { vi } from 'vitest';
import { testMessages } from '../../../../i18n/testing/messages';
import { Toaster } from '../../../../components/ui/toast';
import { CoreKeysPage, type CoreKey, type KeysActions, type KeysPageData } from '../index';
import type { AuthResult } from '../../../auth';

export const key: CoreKey = {
  id: '42',
  name: 'Production',
  maskedKey: 'sk-abCD**********wXYZ',
  enabled: true,
  createdAt: '2026-10-23T00:00:00Z',
  expiresAt: '2027-01-01T00:00:00Z',
  revokedAt: null,
  budgetMicro: '1000000',
  spentMicro: '1',
  reservedMicro: '2',
  models: ['test/model'],
  status: 'active',
};
export const initial = {
  ok: true as const,
  data: { items: [key], total: '41', page: 1, size: 20 },
};
export const created = {
  ok: true as const,
  data: {
    id: '43',
    secret: 'oak_private_real_credential_123456789',
    maskedKey: 'sk-abCD**********wXYZ',
    expiresAt: '2027-01-01T00:00:00Z',
  },
};

export type KeysTestPort = KeysActions & {
  list: (input: KeysQuery) => Promise<AuthResult<KeysPageData>>;
  models: () => Promise<AuthResult<KeyModelOption[]>>;
};

export function actions(): KeysTestPort {
  return {
    list: vi.fn().mockResolvedValue(initial),
    models: vi.fn().mockResolvedValue({
      ok: true,
      data: [
        { id: 'test/model', available: true },
        { id: 'other/model', available: true },
      ],
    }),
    create: vi.fn().mockResolvedValue(created),
    update: vi
      .fn()
      .mockImplementation((id: string, input: Partial<CoreKey>) =>
        Promise.resolve({ ok: true, data: { ...key, id, ...input } }),
      ),
    revoke: vi.fn().mockResolvedValue({ ok: true, data: null }),
    setEnabled: vi.fn().mockImplementation((id: string, enabled: boolean) =>
      Promise.resolve({
        ok: true,
        data: { ...key, id, enabled, status: enabled ? 'active' : 'disabled' },
      }),
    ),
  };
}

export const keysTestOwner = { id: '42', issuer: 'https://core.example' };

export function keysSnapshot(result: AuthResult<KeysPageData>) {
  return { owner: keysTestOwner, result, dataUpdatedAt: Date.now() };
}

export function KeysQueryTestProvider({
  children,
  port,
}: {
  children: React.ReactNode;
  port: KeysTestPort;
}) {
  const [source] = useState(() => ({
    getIdentity: () => ({ status: 'authenticated' as const, owner: keysTestOwner, revision: 0 }),
    subscribe: () => () => {},
  }));
  useLayoutEffect(() => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = new URL(
        url instanceof Request ? url.url : url.toString(),
        'https://oneaster.test',
      );
      const headers = new Headers(init?.headers);
      if (
        headers.get('X-OneAster-Owner') !== keysTestOwner.id ||
        headers.get('X-OneAster-Issuer') !== keysTestOwner.issuer
      )
        throw new Error('Unexpected owner');
      if (path.pathname === '/api/console/key-models') return Response.json(await port.models());
      if (path.pathname !== '/api/console/keys') throw new Error('Unexpected keys URL');
      const input = Object.fromEntries(
        Array.from(path.searchParams, ([parameter, value]) => [
          parameter,
          parameter === 'page' || parameter === 'size' ? Number(value) : value,
        ]),
      );
      return Response.json(await port.list(input));
    });
    return () => fetcher.mockRestore();
  }, [port]);
  return (
    <AccountQueryProvider source={source}>
      <QueryFocusBridge />
      {children}
    </AccountQueryProvider>
  );
}

export function Scope({ children, port }: { children: React.ReactNode; port?: KeysTestPort }) {
  const [fallback] = useState(actions);
  return (
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{
        ...testMessages.en,
        console: { ...testMessages.en.console, resource: { credits: 'CREDITS' } },
      }}
    >
      <KeysQueryTestProvider port={port ?? fallback}>
        <Toaster>{children}</Toaster>
      </KeysQueryTestProvider>
    </NextIntlClientProvider>
  );
}

export function renderPage(
  port: KeysTestPort = actions(),
  result: AuthResult<KeysPageData> = initial,
) {
  return render(
    <Scope port={port}>
      <CoreKeysPage
        initial={keysSnapshot(result)}
        actions={port}
        apiOrigin="https://api.oneaster.test"
      />
    </Scope>,
  );
}

export async function openCreate() {
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  const dialog = await screen.findByRole('dialog', { name: 'Create an API key' });
  fireEvent.change(within(dialog).getByLabelText('Key name'), { target: { value: 'New project' } });
  await selectModels(dialog, ['test/model', 'other/model']);
  return dialog;
}

export async function selectModels(dialog: HTMLElement, models: string[]) {
  fireEvent.click(within(dialog).getByRole('button', { name: /^Specific models/ }));
  for (const model of models)
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: model }));
}
