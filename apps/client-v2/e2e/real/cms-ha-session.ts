import { readRealHaConfig } from '../../scripts/real-service-e2e/config';
import { realCmsAdmin, documentPath } from './cms-admin';
import { archiveHaModel, copyHaModel, haStatus } from './cms-ha-publication';

export async function openHaSession(sourceId: string, locale: string) {
  const access = readRealHaConfig();
  const first = await realCmsAdmin(access);
  let second: Awaited<ReturnType<typeof realCmsAdmin>> | undefined;
  try {
    second = await realCmsAdmin(access, access.peerOrigin);
    const subject = await copyHaModel(first, sourceId, locale);
    return { first, second, subject, access, ticketId: '' };
  } catch (error) {
    try {
      await second?.close();
    } finally {
      await first.close();
    }
    throw error;
  }
}
export type HaSession = Awaited<ReturnType<typeof openHaSession>>;
export async function closeHaSession(state: HaSession) {
  const errors: unknown[] = [];
  try {
    if (state.ticketId)
      await state.first.json(
        'DELETE',
        `${documentPath(state.subject.id)}/preview-tickets/${state.ticketId}`,
      );
  } catch (error) {
    errors.push(error);
  }
  try {
    await archiveHaModel(state.first, state.subject);
    if ((await haStatus(state.access.peerOrigin, state.subject)) !== 404)
      throw new Error('The temporary CMS HA model remains public after cleanup');
  } catch (error) {
    errors.push(error);
  }
  for (const result of await Promise.allSettled([state.first.close(), state.second.close()]))
    if (result.status === 'rejected') errors.push(result.reason);
  if (errors.length > 0)
    throw new AggregateError(errors, 'The real CMS HA cleanup did not finish successfully');
}
