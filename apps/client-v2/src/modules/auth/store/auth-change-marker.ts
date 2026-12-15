export const authChangeStorageKey = 'oneaster-auth-change';

export function readAuthChangeMarker() {
  try {
    return { value: localStorage.getItem(authChangeStorageKey), available: true };
  } catch {
    return { value: null, available: false };
  }
}

function writeAuthChangeMarker() {
  try {
    const value = crypto.randomUUID();
    localStorage.setItem(authChangeStorageKey, value);
    return { value, available: true };
  } catch {
    return { value: null, available: false };
  }
}

export function announceAuthChange(context: { channel: BroadcastChannel | null }) {
  const marker = writeAuthChangeMarker();
  context.channel?.postMessage({ type: 'changed', marker: marker.value });
  return marker;
}
