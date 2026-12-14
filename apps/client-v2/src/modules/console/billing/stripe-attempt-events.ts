const stripeAttemptEvent = 'oneaster:stripe-attempt-result';

export function notifyStripeAttemptResult(scope: string) {
  window.dispatchEvent(new CustomEvent(stripeAttemptEvent, { detail: scope }));
}

export function subscribeStripeAttemptResult(listener: (scope: string) => void) {
  function handle(event: Event) {
    if (event instanceof CustomEvent && typeof event.detail === 'string') listener(event.detail);
  }
  window.addEventListener(stripeAttemptEvent, handle);
  return () => window.removeEventListener(stripeAttemptEvent, handle);
}
