import 'server-only';
export { createKeysService } from './create-keys-service.server';
export { readPublicApiOrigin } from './core-api-connection.server';

import { runConsoleQuery, type ConsoleOwner } from '../service/server';
import type { ConsoleQueryInitial } from '../account/query';
import type { KeysPageData } from './core-keys-contract';
import { createKeysService } from './create-keys-service.server';
export { parseKeysParameters } from './keys-query-contract';

export async function readKeys(owner: ConsoleOwner): Promise<ConsoleQueryInitial<KeysPageData>> {
  const result = await runConsoleQuery(
    (request) => createKeysService(request).list(),
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}
