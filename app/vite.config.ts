import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Produces a portable classic-script static build in dist/index.html that runs
 * directly from disk via file:// (double-click in Edge/Chrome) as well as any
 * static HTTP server, with relative paths and no ES module CORS restrictions.
 */
function portableClassicHtmlPlugin(): Plugin {
  return {
    name: 'portable-classic-html',
    enforce: 'post',
    generateBundle(_options, bundle) {
      let htmlKey: string | undefined;
      let jsKey: string | undefined;
      const cssKeys: string[] = [];

      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName.endsWith('.html')) htmlKey = fileName;
        else if (item.type === 'chunk' && item.isEntry) jsKey = fileName;
        else if (item.type === 'asset' && fileName.endsWith('.css')) cssKeys.push(fileName);
      }

      if (!htmlKey || !jsKey) return;
      const htmlAsset = bundle[htmlKey];
      const jsChunk = bundle[jsKey];
      if (!htmlAsset || htmlAsset.type !== 'asset' || !jsChunk || jsChunk.type !== 'chunk') return;

      let cssText = '';
      for (const ck of cssKeys) {
        const asset = bundle[ck];
        if (asset && asset.type === 'asset') {
          cssText += typeof asset.source === 'string' ? asset.source : Buffer.from(asset.source).toString('utf8');
          delete bundle[ck];
        }
      }

      const jsCode = jsChunk.code.replace(/<\/script/gi, '<\\/script');
      delete bundle[jsKey];

      htmlAsset.source = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Brillouin Map Analyzer</title>
    <style>${cssText}</style>
  </head>
  <body>
    <div id="root"></div>
    <script>${jsCode}</script>
  </body>
</html>
`;
    },
  };
}

/**
 * Files of app/help that make up the published manual. app/help is also an Obsidian vault
 * (.obsidian/, notes .md, pasted images/), so only this allowlist is copied into dist/help:
 * anything else added to the folder stays private unless it is listed here.
 */
const HELP_PUBLISHED = ['index.html', 'img'];

/** Copies the standalone illustrated manual (app/help) into dist/help. */
function helpManualPlugin(): Plugin {
  return {
    name: 'copy-help-manual',
    apply: 'build',
    closeBundle() {
      for (const name of HELP_PUBLISHED) {
        const src = fileURLToPath(new URL(`./help/${name}`, import.meta.url));
        const dst = fileURLToPath(new URL(`./dist/help/${name}`, import.meta.url));
        if (existsSync(src)) cpSync(src, dst, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), portableClassicHtmlPlugin(), helpManualPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 100000000,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'assets/app.js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});
