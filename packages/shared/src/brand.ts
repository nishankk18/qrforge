/**
 * Brand constants. This is the ONLY place the product name, domain and support address are defined —
 * change them here and every email, landing page and web page follows.
 */
export const BRAND = {
  /** Product name shown in UI, emails, landing-page footers. */
  name: 'QRForge',
  /** Apex domain of the marketing site (no scheme). */
  domain: 'qrforge.example',
  /** Canonical marketing-site URL (no trailing slash). */
  siteUrl: 'https://qrforge.example',
  /** Public support address (also the reply-to of transactional emails). */
  supportEmail: 'support@qrforge.example',
  /**
   * Short tagline used in meta descriptions, the web manifest, the social card and email footers (every email, the
   * plan-ended and deletion warnings included), so it must stay true when a plan ends: dynamic codes stop then.
   */
  tagline: 'Dynamic QR codes you can change after printing.',
  /** Legal entity name for the footer / terms. */
  legalName: 'QRForge',
  /** Footer credit on hosted landing pages (hidden with the `removeBranding` feature). */
  madeWith: 'Made with QRForge',
} as const;

export type Brand = typeof BRAND;
