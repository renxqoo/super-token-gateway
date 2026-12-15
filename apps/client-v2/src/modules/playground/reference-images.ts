import { referenceLimit } from './contract';

export interface ReferenceLimits {
  maxBytes?: number;
  maxDimension?: number;
}

export async function prepareReferenceImage(
  file: File,
  signal: AbortSignal,
  limits: ReferenceLimits = {},
) {
  signal.throwIfAborted();
  const maximum = limits.maxBytes ?? referenceLimit;
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    file.size > maximum ||
    file.size === 0
  )
    throw new Error('invalid');
  const bitmap = await createImageBitmap(file);
  try {
    signal.throwIfAborted();
    validateDimensions(bitmap, limits.maxDimension ?? 8192);
    if (file.type === 'image/png') return file;
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('invalid');
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error('invalid'))),
        'image/png',
      );
    });
    signal.throwIfAborted();
    if (blob.type !== 'image/png' || blob.size === 0 || blob.size > maximum)
      throw new Error('invalid');
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.png`, { type: 'image/png' });
  } finally {
    bitmap.close();
  }
}

function validateDimensions(bitmap: ImageBitmap, maximum: number) {
  if (
    !bitmap.width ||
    !bitmap.height ||
    bitmap.width > maximum ||
    bitmap.height > maximum ||
    bitmap.width * bitmap.height > 16_777_216
  )
    throw new Error('invalid');
}
