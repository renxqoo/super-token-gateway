import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  workers: 1,
  projects: [{ name: 'visible-media', testMatch: 'creation-video-visibility.media.ts' }],
  use: { ...base.use, headless: false },
});
