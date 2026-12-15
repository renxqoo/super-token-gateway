'use client';

import { useEffect } from 'react';
import { focusManager } from '@tanstack/react-query';

export function QueryFocusBridge() {
  useEffect(() => {
    const focus = () => {
      if (!document.hidden) focusManager.onFocus();
    };
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, []);
  return null;
}
