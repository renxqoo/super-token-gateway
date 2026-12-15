'use server';

import type { CreateKeyInput, UpdateKeyInput } from '../../modules/console/keys';
import { createKeysService } from '../../modules/console/keys/server';
import { runConsoleQuery, type ConsoleOwner } from '../../modules/console/service/server';

export async function createKey(owner: ConsoleOwner, input: CreateKeyInput) {
  return runConsoleQuery((request) => createKeysService(request).create(input), true, owner);
}
export async function updateKey(owner: ConsoleOwner, id: string, input: UpdateKeyInput) {
  return runConsoleQuery((request) => createKeysService(request).update(id, input), true, owner);
}
export async function setKeyEnabled(owner: ConsoleOwner, id: string, enabled: boolean) {
  return runConsoleQuery(
    (request) => createKeysService(request).setEnabled(id, enabled),
    true,
    owner,
  );
}
export async function revokeKey(owner: ConsoleOwner, id: string) {
  return runConsoleQuery((request) => createKeysService(request).revoke(id), true, owner);
}
