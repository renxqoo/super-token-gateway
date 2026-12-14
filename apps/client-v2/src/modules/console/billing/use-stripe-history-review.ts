'use client';

import { useEffect, useState } from 'react';
import { useAccountQueryScope } from '../../../lib/query';
import { readStripePendingAttempt, stripeAttemptScope } from './stripe-attempt-storage';
import { subscribeStripeAttemptResult } from './stripe-attempt-events';

export function useStripeHistoryReview(scope: string) {
  const account = useAccountQueryScope();
  const [review, setReview] = useState<{
    account: typeof account;
    scope: string;
    attemptId: string;
  } | null>(null);
  useEffect(() => {
    const current = account.capture();
    function sync(changedScope: string) {
      if (
        !current() ||
        changedScope !== scope ||
        !account.owner ||
        stripeAttemptScope(account.owner) !== scope
      )
        return;
      const attemptId = readStripePendingAttempt(scope);
      setReview(attemptId ? { account, scope, attemptId } : null);
    }
    sync(scope);
    return subscribeStripeAttemptResult(sync);
  }, [account, scope]);
  return review?.account === account && review.scope === scope ? review.attemptId : null;
}
