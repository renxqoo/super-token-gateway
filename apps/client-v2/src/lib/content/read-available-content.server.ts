import 'server-only';
import { ContentReadError } from './content-error';

export async function readAvailableContent<T>(reading: Promise<T>): Promise<T | null> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof ContentReadError) return null;
    throw error;
  }
}
