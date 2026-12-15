import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { SupportRoute } from '../support-route.server';

const boundary = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  list: vi.fn(),
  detail: vi.fn(),
  auth: vi.fn(),
}));

vi.mock('../../../../../modules/auth/server', () => ({
  readNextAuthSnapshot: boundary.auth,
}));
vi.mock('../../console-auth-boundary', () => ({
  ConsoleAuthBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../../../../modules/console/support', () => ({
  SupportListPage: () => <div role="main">Support list</div>,
  SupportDetailPage: () => <div>Support detail</div>,
  SupportNewPage: () => <div>New support ticket</div>,
}));
vi.mock('../../../../../modules/console/support/server', () => ({
  readSupportBootstrap: boundary.bootstrap,
  readSupportList: boundary.list,
  readSupportDetail: boundary.detail,
}));
vi.mock('../../../../_actions/support', () => ({
  createSupportTicket: vi.fn(),
  replySupportTicket: vi.fn(),
  changeSupportStatus: vi.fn(),
  deleteSupportUpload: vi.fn(),
}));

beforeEach(() => {
  boundary.auth.mockReset().mockResolvedValue({
    status: 'authenticated',
    session: { user: { id: 'owner', issuer: 'gateway' } },
  });
  boundary.list.mockReset();
  boundary.detail.mockReset();
  boundary.bootstrap.mockReset().mockResolvedValue({
    owner: { id: 'owner', issuer: 'gateway' },
    dataUpdatedAt: Date.now(),
    result: {
      ok: false,
      error: { kind: 'business', upstreamCode: 'support_disabled' },
    },
  });
});

test('support content renders when published translations are missing', async () => {
  const html = renderToStaticMarkup(await SupportRoute({}));
  expect(html).toContain('Support list');
  expect(boundary.bootstrap).toHaveBeenCalledExactlyOnceWith({ id: 'owner', issuer: 'gateway' });
});

test.each(['anonymous', 'restoring', 'unavailable'])(
  'support %s snapshot renders recovery without any private read',
  async (status) => {
    boundary.auth.mockResolvedValue({ status });
    const route = await SupportRoute({ id: 'private-ticket', mode: 'admin' });
    expect(route.props).toHaveProperty('recoveryKey');
    expect(boundary.bootstrap).not.toHaveBeenCalled();
    expect(boundary.list).not.toHaveBeenCalled();
    expect(boundary.detail).not.toHaveBeenCalled();
  },
);
test.each(['user', 'admin'] as const)(
  'support %s SSR directly reads its real parameters and binds only write Actions',
  async (mode) => {
    const seed = {
      owner: { id: 'owner', issuer: 'gateway' },
      result: { ok: true, data: { capabilities: { enabled: true }, canManage: true } },
      dataUpdatedAt: 1234,
    };
    boundary.bootstrap.mockResolvedValue(seed);
    const list = { ...seed, mode, query: { page: 1, size: 20 } };
    boundary.list.mockResolvedValue(list);
    const route = await SupportRoute({ mode });
    expect(boundary.list).toHaveBeenCalledExactlyOnceWith(seed.owner, mode, { page: 1, size: 20 });
    expect(route.props.children.props).toMatchObject({ bootstrap: seed, initial: list, mode });
    const detail = { ...seed, mode, id: 'ticket', page: 1 };
    boundary.detail.mockResolvedValue(detail);
    const detailRoute = await SupportRoute({ mode, id: 'ticket' });
    expect(boundary.detail).toHaveBeenCalledExactlyOnceWith(seed.owner, mode, { id: 'ticket' });
    expect(detailRoute.props.children.props.initial).toBe(detail);
    expect(Object.keys(detailRoute.props.children.props.actions).toSorted()).toEqual([
      'create',
      'removeUpload',
      'reply',
      'status',
    ]);
  },
);
test('disabled capabilities and non-admin bootstrap do not create artificial list or conversation SSR snapshots', async () => {
  for (const data of [
    { capabilities: { enabled: false }, canManage: true },
    { capabilities: { enabled: true }, canManage: false },
  ]) {
    boundary.bootstrap.mockResolvedValue({
      owner: { id: 'owner' },
      result: { ok: true, data },
      dataUpdatedAt: 1234,
    });
    const route = await SupportRoute({ mode: 'admin', id: 'ticket' });
    expect(route.props.children.props.initial).toBeUndefined();
  }
  expect(boundary.detail).not.toHaveBeenCalled();
  expect(boundary.list).not.toHaveBeenCalled();
});
