/** robots.txt — everything public except the dashboard; points crawlers at the sitemap for this build's site URL. */
import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ site }) => {
  const sitemap = new URL('/sitemap-index.xml', site ?? 'https://qrforge.example').href;
  const body = ['User-agent: *', 'Disallow: /app', '', `Sitemap: ${sitemap}`, ''].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
