import type { Page } from '@playwright/test';

export function readPageScroll(page: Page) {
  return page.evaluate(() => {
    const root = getComputedStyle(document.documentElement).overflowY;
    const body = getComputedStyle(document.body).overflowY;
    return { top: window.scrollY, locked: /hidden|clip/.test(root) || /hidden|clip/.test(body) };
  });
}
