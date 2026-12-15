import { randomUUID } from 'node:crypto';
import {
  registerRealServiceSecret,
  type readRealCmsAccess,
} from '../../scripts/real-service-e2e/config';
import { realJsonBody, realRecord, realRequest, realString } from './content-http';

type Access = ReturnType<typeof readRealCmsAccess>;
export async function realCmsAdmin(access: Access, origin = access.cmsOrigin) {
  const response = await realRequest(origin, '/v1/auth/login', {
    method: 'POST',
    body: { email: access.email, password: access.password },
  });
  const login = await realJsonBody(response);
  const token = realString(login.token, 'CMS session');
  registerRealServiceSecret(token);
  async function request(method: string, path: string, body?: unknown) {
    return realRequest(origin, path, {
      method,
      body,
      headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': randomUUID() },
    });
  }
  return {
    async json(method: string, path: string, body?: unknown) {
      const result = await request(method, path, body);
      if (!result.ok) {
        await result.body?.cancel();
        throw new Error(
          `The real CMS admin ${method} ${new URL(path, origin).pathname} failed (HTTP ${result.status})`,
        );
      }
      return realJsonBody(result);
    },
    async close() {
      const closed = await request('POST', '/v1/auth/logout');
      await closed.body?.cancel();
      if (closed.status !== 204) throw new Error('The real CMS session could not be closed');
    },
  };
}
export type RealCmsAdmin = Awaited<ReturnType<typeof realCmsAdmin>>;
export function documentPath(id: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))
    throw new Error('The real CMS model requires a UUID');
  return `/v1/collections/models/documents/${id}`;
}
export function documentRevision(value: Record<string, unknown>) {
  if (
    typeof value.revision !== 'number' ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1
  )
    throw new Error('The real CMS document requires a revision');
  return value.revision;
}
export async function issueRealPreview(
  admin: RealCmsAdmin,
  input: { id: string; revision: number; slug: string; locale: string; appOrigin: string },
) {
  const ticket = await admin.json('POST', `${documentPath(input.id)}/preview-tickets`, {
    expectedRevision: input.revision,
    locale: input.locale,
  });
  const ticketId = realString(ticket.ticketId, 'preview ticket ID');
  documentPath(ticketId);
  const expiresAt = realString(ticket.expiresAt, 'preview expiration');
  const url = new URL(realString(ticket.url, 'preview entry URL'));
  const grant = url.searchParams.get('grant') ?? '';
  if (
    url.origin !== input.appOrigin ||
    url.pathname !== '/api/content-preview' ||
    url.hash ||
    [...url.searchParams].length !== 3 ||
    ['slug', 'locale', 'grant'].some((key) => url.searchParams.getAll(key).length !== 1) ||
    url.searchParams.get('slug') !== input.slug ||
    url.searchParams.get('locale') !== input.locale ||
    !/^[A-Za-z0-9_-]{43,1024}$/.test(grant) ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= Date.now() ||
    Date.parse(expiresAt) > Date.now() + 600_000
  )
    throw new Error('The CMS issued an invalid opaque preview ticket');
  registerRealServiceSecret(grant);
  return { ticketId, expiresAt, grant };
}
export function nativeModel(value: Record<string, unknown>) {
  documentRevision(value);
  return {
    id: realString(value.id, 'document UUID'),
    data: realRecord(value.data),
    revision: documentRevision(value),
  };
}
