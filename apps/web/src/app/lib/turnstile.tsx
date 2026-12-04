/**
 * Cloudflare Turnstile ("I am human" check) for the sign-in form. Only active when the site is built with
 * PUBLIC_TURNSTILE_SITE_KEY; the API then needs the matching TURNSTILE_SECRET_KEY (apps/worker/src/lib/turnstile.ts)
 * and rejects magic-link requests without a valid `turnstileToken`. Without the site key nothing is loaded.
 *
 * Tokens are single-use: after every request the caller bumps `resetKey` so the widget issues a new one.
 * The public contact form (an Astro page) uses the widget's implicit mode instead (components/site/ContactForm.astro).
 */
import { useEffect, useRef } from 'react';

export const TURNSTILE_SITE_KEY: string = (import.meta.env.PUBLIC_TURNSTILE_SITE_KEY ?? '').trim();
export const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileRenderOptions {
  sitekey: string;
  callback: (token: string) => void;
  'expired-callback': () => void;
  'error-callback': () => void;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'flexible' | 'compact';
  action?: string;
}

interface TurnstileApi {
  render(el: HTMLElement, opts: TurnstileRenderOptions): string;
  reset(widgetId?: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

/** Loads Cloudflare's script once (explicit rendering). */
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () =>
        window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load'));
      script.onerror = () => {
        scriptPromise = null;
        script.remove();
        reject(new Error('Turnstile did not load'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

/**
 * The widget. `onToken(token)` fires when the check passes and `onToken(null)` when the token expires or the check
 * fails. Changing `resetKey` resets it (new token needed after each request).
 */
export function TurnstileWidget({
  siteKey = TURNSTILE_SITE_KEY,
  onToken,
  resetKey = 0,
  action,
}: {
  siteKey?: string;
  onToken: (token: string | null) => void;
  resetKey?: number;
  action?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    if (!siteKey || !boxRef.current) return;
    let cancelled = false;
    const box = boxRef.current;
    loadTurnstile()
      .then((ts) => {
        if (cancelled) return;
        widgetId.current = ts.render(box, {
          sitekey: siteKey,
          theme: 'light',
          size: 'flexible',
          action,
          callback: (token) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
        });
      })
      .catch(() => onTokenRef.current(null));
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, action]);

  useEffect(() => {
    if (resetKey > 0 && widgetId.current && window.turnstile) {
      onTokenRef.current(null);
      window.turnstile.reset(widgetId.current);
    }
  }, [resetKey]);

  if (!siteKey) return null;
  return <div ref={boxRef} className="min-h-[65px] w-full" data-turnstile />;
}
