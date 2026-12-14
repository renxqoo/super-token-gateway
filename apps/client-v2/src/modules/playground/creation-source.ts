import { z } from 'zod';

export const creationSourceSchema = z.strictObject({
  modelDocumentId: z.uuid(),
  modelVersionId: z.uuid(),
  showcaseId: z.uuid(),
  recipeHash: z.string().regex(/^[a-f0-9]{64}$/),
  applyId: z.uuid(),
  modified: z.boolean(),
});
export type CreationSource = z.infer<typeof creationSourceSchema>;
export type CreationEventName =
  | 'artwork_impression'
  | 'artwork_preview'
  | 'recipe_applied'
  | 'generation_submitted'
  | 'generation_result'
  | 'result_downloaded';
export interface CreationEvent extends Omit<CreationSource, 'modified' | 'recipeHash' | 'applyId'> {
  recipeHash: string | null;
  applyId: string | null;
  eventId: string;
  event: CreationEventName;
  occurredAt: string;
  intentId?: string;
  requestId?: string;
}
export function creationEvent(
  event: CreationEventName,
  source: CreationSource,
  association: { intentId?: string; requestId?: string } = {},
): CreationEvent {
  const { modified: _, ...publicSource } = source;
  return {
    eventId: crypto.randomUUID(),
    event,
    occurredAt: new Date().toISOString(),
    ...publicSource,
    ...association,
  };
}
export function emitCreationEvent(event: CreationEvent) {
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent('oneaster:creation', { detail: event }));
}

export function artworkEvent(
  event: 'artwork_impression' | 'artwork_preview',
  model: { documentId?: string; versionId?: string },
  item: { id: string; recipeHash: string | null },
): CreationEvent | null {
  return model.documentId && model.versionId
    ? {
        eventId: crypto.randomUUID(),
        event,
        occurredAt: new Date().toISOString(),
        modelDocumentId: model.documentId,
        modelVersionId: model.versionId,
        showcaseId: item.id,
        recipeHash: item.recipeHash,
        applyId: null,
      }
    : null;
}
