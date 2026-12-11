import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'brillouin-map-analyzer',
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
