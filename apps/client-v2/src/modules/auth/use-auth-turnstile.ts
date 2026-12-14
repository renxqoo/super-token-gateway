import { useEffect, useRef, useState, type RefObject } from 'react';
import { createAuthTurnstileWidget } from './create-auth-turnstile-widget';
import type { AuthTurnstilePhase } from './create-auth-turnstile-widget';

interface VerificationOptions {
  siteKey?: string;
  action: 'login' | 'register';
  language: string;
  active: boolean;
}

interface VerificationToken {
  scope: string;
  value: string;
  expiresAt: number;
}

export function useAuthTurnstile({ siteKey, action, language, active }: VerificationOptions) {
  const containerRef = useRef<HTMLDivElement>(null);
  const token = useRef<VerificationToken | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ scope: string; phase: AuthTurnstilePhase } | null>(null);
  const scope = `${siteKey}:${action}:${language}:${active}:${attempt}`;
  const phase = result?.scope === scope ? result.phase : 'loading';
  useEffect(() => {
    const target = containerRef.current;
    const dispose =
      siteKey && active && target
        ? createAuthTurnstileWidget(target, {
            siteKey,
            action,
            language,
            onChange: (nextPhase, value) => {
              token.current = value ? { scope, value, expiresAt: Date.now() + 300000 } : null;
              setResult({ scope, phase: nextPhase });
            },
            onRefresh: () => setAttempt((value) => value + 1),
          })
        : undefined;
    return () => {
      token.current = null;
      dispose?.();
    };
  }, [siteKey, action, language, active, scope]);
  useEffect(
    () =>
      siteKey && active
        ? watchExpiry(token, scope, () => setAttempt((value) => value + 1))
        : undefined,
    [scope, siteKey, active],
  );
  return {
    containerRef,
    phase,
    required: Boolean(siteKey),
    ready: !siteKey || phase === 'verified',
    getToken: () => readToken(token, scope, () => setAttempt((value) => value + 1)),
    reset: () => {
      token.current = null;
      setAttempt((value) => value + 1);
    },
  };
}

function readToken(token: RefObject<VerificationToken | null>, scope: string, expire: () => void) {
  const { current } = token;
  if (!current || current.scope !== scope) return null;
  if (current.expiresAt > Date.now()) return current.value;
  token.current = null;
  expire();
  return null;
}

function watchExpiry(
  token: RefObject<VerificationToken | null>,
  scope: string,
  expire: () => void,
) {
  const check = () => {
    if (document.visibilityState === 'visible') readToken(token, scope, expire);
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', check);
  return () => {
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('focus', check);
    window.removeEventListener('pageshow', check);
  };
}
