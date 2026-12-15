import { minimaxFixtureTasks } from './minimax-media-fixtures';
import { createHash } from 'node:crypto';

export const mediaImageModelId = 'media-fixture/image-v1';
export const mediaVideoModelId = 'media-fixture/video-v1';
export const mediaPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lRsAAAAASUVORK5CYII=',
  'base64',
);
const sha256 = createHash('sha256').update(mediaPng).digest('hex');
function taskId(owner: string, kind: string, index: number) {
  const hash = createHash('sha256').update(`${owner}:${kind}:${index}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
export function mediaFixtureTasks(owner: string) {
  return [
    ...Array.from({ length: 11 }, (_, index) => mediaFixtureTask(owner, 'image', index)),
    mediaFixtureTask(owner, 'video', 0),
    ...minimaxFixtureTasks(owner),
  ];
}
function mediaFixtureTask(owner: string, kind: 'image' | 'video', index: number) {
  return {
    id: taskId(owner, kind, index),
    user_id: owner,
    key_id: '789',
    model: kind === 'image' ? mediaImageModelId : mediaVideoModelId,
    kind,
    upstream_model: 'test-only-supplier-model',
    state: 'success',
    billing_state: 'settled',
    price_version: 1,
    unit_price_micro: '4001',
    reservation_micro: '4001',
    charge_micro: '4001',
    error_code: null,
    input: { prompt: 'private-media-fixture-prompt' },
    quantity: kind === 'image' ? 1 : 5,
    unit: kind === 'image' ? 'image' : 'second',
    estimated_supplier_credits: '0.8',
    actual_supplier_credits: '0.8',
    supplier_cost_unit: 'kie_credit',
    created_at: `2026-10-23T00:${String(59 - index).padStart(2, '0')}:00Z`,
    updated_at: '2026-10-23T01:00:00Z',
    failure: null,
    artifact_available: true,
    artifact:
      kind === 'image'
        ? {
            media_type: 'image/png',
            sha256,
            size_bytes: String(mediaPng.byteLength),
            width: 1,
            height: 1,
          }
        : {
            media_type: 'video/mp4',
            url: 'https://file.aiquickdraw.com/oneaster-media-fixture.mp4',
            temporary: true,
            archived: false,
            preview_supported: true,
            delivery: 'provider_url',
          },
  };
}
