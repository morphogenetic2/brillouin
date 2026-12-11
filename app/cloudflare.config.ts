import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'brillouin',
    compatibilityDate: '2026-12-11',
    workersDev: true,
    previewUrls: true,
    assets: {
      notFoundHandling: 'single-page-application',
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
  },
});
