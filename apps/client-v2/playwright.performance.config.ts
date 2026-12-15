import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  projects: [{ name: 'performance', testMatch: '**/query-performance.spec.ts' }],
});
