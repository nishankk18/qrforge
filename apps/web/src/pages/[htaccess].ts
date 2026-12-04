/**
 * Emits `dist/.htaccess` for Hostinger at build time (template: src/components/site/htaccess.ts).
 * Generated rather than copied from public/ because the Content-Security-Policy must name the PUBLIC_API_URL,
 * PUBLIC_SHORT_URL, (optional) PostHog and (optional) Turnstile origins of the build.
 */
import type { APIRoute, GetStaticPaths } from 'astro';
import { buildHtaccess } from '../components/site/htaccess';
import { API_URL, SHORT_URL } from '../components/site/site';

export const getStaticPaths = (() => [{ params: { htaccess: '.htaccess' } }]) satisfies GetStaticPaths;

export const GET: APIRoute = () => {
  const posthogHost = import.meta.env.PUBLIC_POSTHOG_KEY
    ? import.meta.env.PUBLIC_POSTHOG_HOST || 'https://eu.i.posthog.com'
    : null;
  const turnstile = !!import.meta.env.PUBLIC_TURNSTILE_SITE_KEY?.trim();
  return new Response(buildHtaccess({ apiUrl: API_URL, shortUrl: SHORT_URL, posthogHost, turnstile }), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
