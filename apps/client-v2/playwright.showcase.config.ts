import { defineConfig } from '@playwright/test';
import base from './playwright.config';

if (!process.env.ONEASTER_E2E_SHOWCASE_CMS_ORIGIN)
  throw new Error('Showcase producer verification requires an isolated CMS origin');
export default defineConfig({
  ...base,
  projects: [{ name: 'cms-producer', testMatch: 'showcase-producer.producer.ts' }],
});
