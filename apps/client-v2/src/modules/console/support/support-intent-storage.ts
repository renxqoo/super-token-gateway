import { supportIntentSchema } from './support-input';
import type { SupportIntent } from './support-contract';

export function readSupportIntent(scope: string): SupportIntent | null {
  try {
    const raw = sessionStorage.getItem(scope);
    if (!raw || raw.length > 16000) return null;
    const parsed = supportIntentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export function saveSupportIntent(scope: string, intent: SupportIntent | null) {
  try {
    if (intent) sessionStorage.setItem(scope, JSON.stringify(intent));
    else sessionStorage.removeItem(scope);
    return true;
  } catch {
    return false;
  }
}
