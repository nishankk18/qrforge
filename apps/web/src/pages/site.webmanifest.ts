/** Web app manifest (brand name from @qrforge/shared so it only lives in brand.ts). Installs open the dashboard. */
import { BRAND } from '@qrforge/shared/brand';
import { COLORS } from '@qrforge/shared/tokens';
import type { APIRoute } from 'astro';

export const GET: APIRoute = () => {
  const manifest = {
    name: BRAND.name,
    short_name: BRAND.name,
    description: BRAND.tagline,
    start_url: '/app/',
    scope: '/',
    display: 'standalone',
    background_color: COLORS.paper,
    theme_color: COLORS.ink,
    icons: [
      { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  return new Response(JSON.stringify(manifest, null, 2), {
    headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' },
  });
};
