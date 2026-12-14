'use server';

import { runConsoleQuery, type ConsoleOwner } from '../../modules/console/service/server';
import { createSupportService } from '../../modules/console/support/server';
import type { SupportMode, SupportIntent, SupportStatus } from '../../modules/console/support';

export async function createSupportTicket(owner: ConsoleOwner, input: SupportIntent) {
  return runConsoleQuery((request) => createSupportService(request).create(input), true, owner);
}
export async function replySupportTicket(
  { owner, mode }: { owner: ConsoleOwner; mode: SupportMode },
  id: string,
  input: SupportIntent,
) {
  return runConsoleQuery(
    (request) => createSupportService(request, mode).reply(id, input),
    true,
    owner,
  );
}
export async function changeSupportStatus(
  { owner, mode }: { owner: ConsoleOwner; mode: SupportMode },
  id: string,
  input: { status: SupportStatus; version: number },
) {
  return runConsoleQuery(
    (request) => createSupportService(request, mode).status(id, input),
    true,
    owner,
  );
}
export async function deleteSupportUpload(owner: ConsoleOwner, id: string) {
  return runConsoleQuery((request) => createSupportService(request).removeUpload(id), true, owner);
}
