import type { Locator } from '@playwright/test';

export async function settleTransitions(locator: Locator) {
  await locator.evaluate(async (element) => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
}
