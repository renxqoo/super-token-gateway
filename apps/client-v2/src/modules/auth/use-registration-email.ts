import { useEffect, useRef, useState, type RefObject } from 'react';
import { QueryReadError, readQueryResult } from '../../lib/query';
import type { AuthError, AuthResult } from './auth-contract';
import { readRegistrationEmail, registrationEmailIdentity } from './registration-validation';
import { isRegistrationCapabilityError } from './registration-policy';

const resendSeconds = 60;

export function useRegistrationEmail(
  enabled: boolean,
  options: { onCapabilitiesChanged?: () => void; request?: RefObject<AbortController | null> },
) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [feedback, setFeedback] = useState<AuthResult<null> | null>(null);
  const address = readRegistrationEmail(email);
  const identity = address && registrationEmailIdentity(address);
  const occupied = useOccupiedAddresses(identity);
  const cooldown = useResendCooldown(identity);
  const request = useCodeRequest(enabled, options.request);

  function changeEmail(value: string) {
    if (value === email) return;
    request.cancel();
    setEmail(value);
    setCode('');
    setFeedback(null);
  }

  async function send() {
    if (!enabled || request.active() || cooldown.blocked() || occupied.error) return;
    if (!address || !identity)
      return setFeedback({ ok: false, error: { kind: 'validation', field: 'email' } });
    const controller = request.start();
    setFeedback(null);
    const result = await sendRegistrationEmail(address, controller.signal);
    if (!request.finish(controller)) return;
    setFeedback(result);
    if (!result.ok) {
      occupied.remember(result.error);
      if (result.error.kind === 'rate-limited')
        cooldown.start(result.error.retryAfterSeconds ?? resendSeconds);
      if (isRegistrationCapabilityError(result.error)) options.onCapabilitiesChanged?.();
      return;
    }
    setCode('');
    cooldown.start(resendSeconds, identity);
  }

  return {
    email,
    code,
    changeEmail,
    setCode,
    send,
    ...emailFeedback(feedback, { occupied, request, cooldown }),
  };
}

function useOccupiedAddresses(identity: string | null) {
  const [occupied, setOccupied] = useState<ReadonlyMap<string, AuthError>>(() => new Map());
  return {
    error: identity ? occupied.get(identity) : undefined,
    remember(this: void, error: AuthError) {
      if (!identity || error.upstreamCode !== 'registration_email_taken') return false;
      setOccupied((previous) => new Map(previous).set(identity, error));
      return true;
    },
  };
}

function useCodeRequest(enabled: boolean, navigation?: RefObject<AbortController | null>) {
  const own = useRef<AbortController | null>(null);
  const current = navigation ?? own;
  const [pending, setPending] = useState<AbortController | null>(null);
  useEffect(() => (enabled ? () => cancelRequest(current) : undefined), [current, enabled]);

  return {
    active: () => current.current !== null,
    sending: enabled && pending !== null && !pending.signal.aborted,
    cancel() {
      cancelRequest(current);
      setPending(null);
    },
    start() {
      const controller = new AbortController();
      current.current = controller;
      setPending(controller);
      return controller;
    },
    finish(controller: AbortController) {
      if (current.current !== controller) return false;
      current.current = null;
      setPending(null);
      return !controller.signal.aborted;
    },
  };
}

function useResendCooldown(address: string | null) {
  const [deadlines, setDeadlines] = useState<ReadonlyMap<string | null, number>>(() => new Map());
  const [now, setNow] = useState(Date.now);
  const until = Math.max(deadlines.get(null) ?? 0, deadlines.get(address) ?? 0);
  useEffect(() => startCountdown([...deadlines.values()], setNow), [deadlines]);
  return {
    seconds: Math.max(0, Math.ceil((until - now) / 1000)),
    blocked: () => Date.now() < until,
    start(wait: number, scope: string | null = null) {
      if (wait <= 0) return;
      const started = Date.now();
      const expiresAt = started + Math.ceil(wait) * 1000;
      setNow(started);
      setDeadlines((previous) => {
        const active = new Map([...previous].filter(([, deadline]) => deadline > started));
        return active.set(scope, Math.max(active.get(scope) ?? 0, expiresAt));
      });
    },
  };
}

async function sendRegistrationEmail(
  email: string,
  signal: AbortSignal,
): Promise<AuthResult<null>> {
  try {
    await readQueryResult('/api/auth/register/email-code', {
      parse(data) {
        if (data !== null) throw new QueryReadError({ kind: 'invalid-response' });
        return null;
      },
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      signal,
      retry: false,
    });
    return { ok: true, data: null };
  } catch (error) {
    if (
      error instanceof QueryReadError &&
      error.httpStatus === 429 &&
      error.kind === 'invalid-response'
    )
      return {
        ok: false,
        error: { kind: 'rate-limited', retryAfterSeconds: error.retryAfterSeconds },
      };
    return { ok: false, error: error instanceof QueryReadError ? error : { kind: 'network' } };
  }
}

function startCountdown(deadlines: number[], onTick: (now: number) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(now: number) {
    const next = Math.min(...deadlines.filter((deadline) => deadline > now));
    if (!Number.isFinite(next)) return;
    timer = setTimeout(
      () => {
        const current = Date.now();
        onTick(current);
        schedule(current);
      },
      Math.min(1000, next - now),
    );
  }
  const now = Date.now();
  if (deadlines.length > 0) onTick(now);
  schedule(now);
  return () => clearTimeout(timer);
}

function emailFeedback(
  result: AuthResult<null> | null,
  {
    occupied,
    request,
    cooldown,
  }: {
    occupied: ReturnType<typeof useOccupiedAddresses>;
    request: ReturnType<typeof useCodeRequest>;
    cooldown: ReturnType<typeof useResendCooldown>;
  },
) {
  return {
    sent: result?.ok === true,
    sending: request.sending,
    error: occupied.error ?? (result && !result.ok ? result.error : null),
    addressTaken: Boolean(occupied.error),
    rememberOccupied: occupied.remember,
    seconds: cooldown.seconds,
  };
}

function cancelRequest(request: RefObject<AbortController | null>) {
  request.current?.abort();
  request.current = null;
}
