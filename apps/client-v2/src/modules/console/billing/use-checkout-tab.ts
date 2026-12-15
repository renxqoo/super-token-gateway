'use client';

import { createElement, useEffect, useRef, useState, type RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import { PaymentCheckoutLoading } from './payment-checkout-loading';

interface CheckoutTab {
  navigate: (url: string, recoveryScope?: string) => boolean;
  closePending: () => void;
  isOpen: () => boolean;
}
type CheckoutFailure = 'popupBlocked' | 'checkoutLost';
interface CheckoutContext {
  pending: RefObject<CheckoutTab | null>;
  setFailure: (value: CheckoutFailure | null) => void;
  start: () => void;
  finish: () => void;
  label: string;
  recoveryScope?: string;
}

export function useCheckoutTab(label: string, recoveryScope?: string) {
  const [failure, setFailure] = useState<CheckoutFailure | null>(null);
  const pending = useRef<CheckoutTab | null>(null);
  const activity = useCheckoutReturn();
  useEffect(
    () => () => {
      pending.current?.closePending();
      pending.current = null;
    },
    [],
  );
  return {
    ...activity,
    blocked: failure !== null,
    failure,
    begin: (create: (available: () => boolean) => Promise<string | null>) =>
      launch(
        {
          pending,
          setFailure,
          start: activity.start,
          finish: activity.finish,
          label,
          recoveryScope,
        },
        create,
      ),
  };
}

function useCheckoutReturn() {
  const [returned, setReturned] = useState(false);
  const [active, setActive] = useState(false);
  const activity = useRef({ started: false, away: false });
  useEffect(() => {
    function away() {
      if (activity.current.started) activity.current.away = true;
    }
    function resume() {
      if (document.hidden || !activity.current.started || !activity.current.away) return;
      activity.current.away = false;
      setReturned(true);
    }
    function visibility() {
      if (document.hidden) away();
      else resume();
    }
    window.addEventListener('blur', away);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('blur', away);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  function start() {
    activity.current = { started: true, away: false };
    setReturned(false);
    setActive(true);
  }
  function finish() {
    activity.current = { started: false, away: false };
    setReturned(false);
    setActive(false);
  }
  return { returned, active, start, finish };
}

async function launch(
  { pending, setFailure, start, finish, label, recoveryScope }: CheckoutContext,
  create: (available: () => boolean) => Promise<string | null>,
) {
  if (pending.current) return;
  start();
  const tab = reserveTab(label);
  setFailure(tab ? null : 'popupBlocked');
  if (!tab) {
    finish();
    return;
  }
  pending.current = tab;
  try {
    const checkout = await create(() => pending.current === tab && tab.isOpen());
    if (pending.current !== tab) return;
    if (!checkout) {
      finish();
      return;
    }
    if (!tab.navigate(checkout, recoveryScope)) {
      setFailure('checkoutLost');
      finish();
    }
  } finally {
    tab.closePending();
    if (pending.current === tab) pending.current = null;
  }
}

function reserveTab(label: string): CheckoutTab | null {
  let tab: Window | null = null;
  try {
    tab = window.open('about:blank', '_blank');
    if (!tab) return null;
    tab.opener = null;
    tab.document.title = label;
    tab.document.documentElement.className = document.documentElement.className;
    tab.document.documentElement.lang = document.documentElement.lang;
    tab.document.documentElement.dir = document.documentElement.dir;
    for (const stylesheet of document.querySelectorAll('link[rel="stylesheet"], style')) {
      const clone = tab.document.importNode(stylesheet, true);
      if (stylesheet instanceof HTMLLinkElement) clone.setAttribute('href', stylesheet.href);
      tab.document.head.append(clone);
    }
    const host = tab.document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center';
    tab.document.body.replaceChildren(host);
    const root = createRoot(host);
    root.render(createElement(PaymentCheckoutLoading, { label }));
    const page = tab;
    let navigated = false;
    let disposed = false;
    return {
      isOpen: () => !page.closed,
      navigate: (url, recoveryScope) => {
        try {
          if (page.closed || !copyRecovery(page, recoveryScope)) return false;
          page.location.replace(url);
          navigated = true;
          return true;
        } catch {
          return false;
        }
      },
      closePending: () => {
        if (!disposed) {
          disposed = true;
          queueMicrotask(() => root.unmount());
        }
        if (!navigated && !page.closed) page.close();
      },
    };
  } catch {
    tab?.close();
    return null;
  }
}

function copyRecovery(page: Window, scope?: string) {
  if (!scope) return true;
  const marker = sessionStorage.getItem(scope);
  if (!marker) return false;
  page.sessionStorage.setItem(scope, marker);
  return page.sessionStorage.getItem(scope) === marker;
}
