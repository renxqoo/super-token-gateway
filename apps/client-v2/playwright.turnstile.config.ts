import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const server = base.webServer;

export default defineConfig({
  ...base,
  projects: [{ name: 'turnstile', testMatch: '**/auth-turnstile.spec.ts' }],
  webServer:
    server && !Array.isArray(server)
      ? { ...server, env: { ...server.env, ONEASTER_E2E_TURNSTILE: '1' } }
      : server,
});
