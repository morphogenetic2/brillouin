import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  build: {
    emptyOutDir: false,
    outDir: path.resolve(__dirname, 'src/generated'),
    lib: {
      entry: path.resolve(__dirname, 'src/worker/analysis.worker.ts'),
      name: 'BrillouinAnalysisWorker',
      formats: ['iife'],
      fileName: () => 'analysis.worker.bundle.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
    minify: 'esbuild',
    sourcemap: false,
  },
});
