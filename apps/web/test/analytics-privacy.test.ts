/** PostHog `before_send` filter: no invite tokens, redirects or search terms leave the app in analytics URLs. */
import { describe, expect, it } from 'vitest';
import { scrubAnalyticsEvent, scrubUrl } from '../src/app/lib/analytics';

const TOKEN = 'k3Yf9-secret_InviteToken_0123456789abcdef';

describe('scrubUrl', () => {
  it('drops secrets and free text from the query string and the hash', () => {
    expect(scrubUrl(`https://qrforge.example/app/invite?token=${TOKEN}`)).toBe(
      'https://qrforge.example/app/invite',
    );
    expect(
      scrubUrl(`https://qrforge.example/app/login?redirect=%2Fapp%2Finvite%3Ftoken%3D${TOKEN}&signup=1`),
    ).toBe('https://qrforge.example/app/login?signup=1');
    expect(scrubUrl('https://qrforge.example/app/?q=anna%40example.com&trash=1#x')).toBe(
      'https://qrforge.example/app/?trash=1',
    );
  });

  it('keeps harmless enum parameters and plain URLs', () => {
    expect(scrubUrl('https://qrforge.example/app/codes/c1?tab=rules')).toBe(
      'https://qrforge.example/app/codes/c1?tab=rules',
    );
    expect(scrubUrl('https://qrforge.example/app/billing?checkout=success')).toBe(
      'https://qrforge.example/app/billing?checkout=success',
    );
    expect(scrubUrl('https://qrforge.example/app/')).toBe('https://qrforge.example/app/');
  });

  it('handles values that are not absolute URLs', () => {
    expect(scrubUrl('$direct')).toBe('$direct');
    expect(scrubUrl(`/app/invite?token=${TOKEN}`)).toBe('/app/invite');
  });
});

describe('scrubAnalyticsEvent', () => {
  it('scrubs every URL-like property of a pageview, including person properties', () => {
    const event = {
      uuid: '1',
      event: '$pageview',
      properties: {
        $current_url: `https://qrforge.example/app/invite?token=${TOKEN}`,
        $referrer: `https://mail.example/inbox?msg=${TOKEN}`,
        $initial_current_url: `https://qrforge.example/app/invite?token=${TOKEN}`,
        $session_entry_url: `https://qrforge.example/app/login?redirect=%2Fapp%2Finvite%3Ftoken%3D${TOKEN}`,
        $pathname: '/app/invite',
        $host: 'qrforge.example',
        count: 3,
      },
      $set_once: { $initial_referrer: `https://qrforge.example/app/invite?token=${TOKEN}` },
    };
    const out = scrubAnalyticsEvent(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out.properties.$current_url).toBe('https://qrforge.example/app/invite');
    expect(out.properties.$referrer).toBe('https://mail.example/inbox');
    expect(out.properties.$session_entry_url).toBe('https://qrforge.example/app/login');
    expect(out.properties.$pathname).toBe('/app/invite');
    expect(out.properties.count).toBe(3);
    expect(out.$set_once.$initial_referrer).toBe('https://qrforge.example/app/invite');
  });

  it('passes null (a dropped event) through', () => {
    expect(scrubAnalyticsEvent(null)).toBeNull();
  });
});

describe('PostHog setup', () => {
  it('runs every event through the scrubber before it is sent', async () => {
    const { posthogOptions } = await import('../src/app/main');
    const options = posthogOptions();
    expect(options.capture_pageview).toBe('history_change');
    expect(options.persistence).toBe('memory');
    const sent = options.before_send({
      uuid: '1',
      event: '$pageview',
      properties: { $current_url: `https://qrforge.example/app/invite?token=${TOKEN}` },
    });
    expect(sent?.properties.$current_url).toBe('https://qrforge.example/app/invite');
  });
});
