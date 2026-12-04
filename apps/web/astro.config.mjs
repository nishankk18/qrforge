// @ts-check
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Monorepo root: the dev server must be allowed to serve workspace packages (packages/shared, packages/qr).
// The realpath variant covers symlinked / virtualized checkouts where Vite sees a different absolute path.
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const fsAllow = [...new Set([repoRoot, realpathSync.native(repoRoot)])];

/**
 * Dev-only SPA fallback: `/app/codes/123` (no file extension) is served by `/app/` so deep links and reloads work
 * in `astro dev`. In production Hostinger's .htaccess does the same rewrite.
 * @returns {import('vite').Plugin}
 */
function appSpaFallback() {
  return {
    name: 'qrforge-app-spa-fallback',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url && (req.method === 'GET' || req.method === 'HEAD')) {
          const [pathname, query] = req.url.split('?');
          if (/^\/app\/.+/.test(pathname) && !/\.[a-z0-9]+$/i.test(pathname)) {
            req.url = `/app/${query ? `?${query}` : ''}`;
          }
        }
        next();
      });
    },
  };
}

// https://astro.build/config
export default defineConfig({
  site: process.env.PUBLIC_SITE_URL || 'https://qrforge.example',
  output: 'static',
  trailingSlash: 'ignore',
  build: { format: 'directory' },
  // Astro 7 defaults to JSX-style whitespace ('jsx': a line break between inline elements no longer renders as a
  // space). The templates were written for the classic HTML rule, so keep it.
  compressHTML: true,
  devToolbar: { enabled: false },
  server: { port: 4321 },
  integrations: [
    react(),
    sitemap({
      // the dashboard SPA is not indexable
      filter: (page) => !new URL(page).pathname.startsWith('/app'),
    }),
  ],
  vite: {
    plugins: [tailwindcss(), appSpaFallback()],
    server: { fs: { allow: fsAllow } },
    // workspace packages ship TypeScript source
    ssr: { noExternal: ['@qrforge/shared', '@qrforge/qr'] },
  },
});
