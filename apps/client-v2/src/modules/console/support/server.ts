import 'server-only';
export { createSupportService } from './create-support-service.server';
export { readSupportReferences } from './support-references.server';
export { uploadSupportAttachment, readSupportAttachment } from './support-binary.server';
export { supportId, supportReferenceQuerySchema } from './support-input';
export {
  supportResponseHeaders,
  supportRouteFailure,
  supportRouteOwner,
  isSupportOwner,
} from './support-route.server';

export {
  parseSupportBootstrapParameters,
  parseSupportListParameters,
  parseSupportDetailParameters,
  parseSupportReferenceParameters,
  parseSupportPageSearchParams,
} from './support-query-contract';

import { runConsoleQuery, type ConsoleOwner } from '../service/server';
import { createSupportService } from './create-support-service.server';
import type { SupportMode, SupportQuery } from './support-contract';
import type { SupportBootstrapInitial, SupportDetailInitial, SupportListInitial } from './query';

export async function readSupportBootstrap(owner: ConsoleOwner): Promise<SupportBootstrapInitial> {
  const result = await runConsoleQuery(
    (request) => createSupportService(request).bootstrap(),
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}
export async function readSupportList(
  owner: ConsoleOwner,
  mode: SupportMode,
  query: SupportQuery,
): Promise<SupportListInitial> {
  const result = await runConsoleQuery(
    (request) => createSupportService(request, mode).list(query),
    false,
    owner,
  );
  return { owner, result, mode, query, dataUpdatedAt: Date.now() };
}
export async function readSupportDetail(
  owner: ConsoleOwner,
  mode: SupportMode,
  input: { id: string; page?: number },
): Promise<SupportDetailInitial> {
  const { id, page = 1 } = input;
  const result = await runConsoleQuery(
    (request) => createSupportService(request, mode).read(id, page),
    false,
    owner,
  );
  return { owner, result, mode, id, page, dataUpdatedAt: Date.now() };
}
