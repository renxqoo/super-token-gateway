import { test as base, expect } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import { observeStylesheets } from './observe-stylesheets';

interface BrowserFixtures {
  watchStylesheets: (context: BrowserContext) => void;
  stylesheetHealth: void;
}

export const test = base.extend<BrowserFixtures>({
  watchStylesheets: async ({ browser }, runFixture, info) => {
    const observations = new Map<BrowserContext, ReturnType<typeof observeStylesheets>>();
    function watch(context: BrowserContext) {
      if (!observations.has(context)) observations.set(context, observeStylesheets(context));
    }
    browser.contexts().forEach(watch);
    try {
      await runFixture(watch);
    } finally {
      for (const observation of observations.values()) observation.stop();
      const failures = [...observations.values()].flatMap((observation) => observation.failures);
      if (failures.length > 0)
        await info.attach('stylesheet-failures', {
          body: JSON.stringify(failures, null, 2),
          contentType: 'application/json',
        });
      expect(failures, 'Every requested stylesheet must load successfully').toEqual([]);
    }
  },
  stylesheetHealth: [
    async ({ context, watchStylesheets }, runFixture) => {
      watchStylesheets(context);
      await runFixture();
    },
    { auto: true },
  ],
});

export { expect };
