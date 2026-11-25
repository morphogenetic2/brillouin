import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60000,
  use: {
    channel: 'msedge',
    headless: true,
    viewport: { width: 1440, height: 960 },
  },
});
