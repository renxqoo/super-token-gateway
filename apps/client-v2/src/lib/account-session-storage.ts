const prefix = 'oneaster:account-session:';

export function accountSessionStorageScope(owner: { id: string; issuer?: string }) {
  return `${prefix}${owner.issuer ?? ''}:${owner.id}:`;
}

export function clearAccountSessionStorage(owner?: { id: string; issuer?: string }) {
  const keep = owner ? accountSessionStorageScope(owner) : null;
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix) && !(keep && key.startsWith(keep))) sessionStorage.removeItem(key);
    }
  } catch {
    return;
  }
}
