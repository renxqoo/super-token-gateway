'use client';

import type { AuthResult } from '../auth-contract';
import { callAuthAction } from '../call-auth-action';
import { announceAuthChange } from '../store/auth-change-marker';
import { requestAuthLock } from '../store/request-auth-lock';

export function runGitHubBrowserMutation<T>(
  action: () => Promise<AuthResult<T>>,
  publishSessionChange = true,
) {
  return requestAuthLock(async () => {
    const result = await callAuthAction(action);
    if (result.ok && publishSessionChange) publishGitHubAuthChange();
    return result;
  }, new AbortController().signal);
}

function publishGitHubAuthChange() {
  const channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('oneaster-auth');
  try {
    announceAuthChange({ channel });
  } finally {
    channel?.close();
  }
}
