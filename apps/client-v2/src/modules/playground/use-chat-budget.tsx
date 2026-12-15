'use client';

import { useEffect, useRef, useState } from 'react';

export function useChatBudget() {
  const budget = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [budgetting, setBudgetting] = useState(false);
  useEffect(
    () => () => {
      budget.current?.abort();
    },
    [],
  );
  function cancelBudget() {
    budget.current?.abort();
    budget.current = null;
    setBudgetting(false);
    submitting.current = false;
  }
  function beginBudget() {
    const controller = new AbortController();
    budget.current = controller;
    submitting.current = true;
    setBudgetting(true);
    return controller;
  }
  function finishBudget(controller: AbortController) {
    if (budget.current === controller) cancelBudget();
  }
  return {
    beginBudget,
    finishBudget,
    isSubmitting: () => submitting.current,
    budgetting,
    setBudgetting,
    cancelBudget,
  };
}
