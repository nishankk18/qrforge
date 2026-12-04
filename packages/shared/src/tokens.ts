/**
 * Design tokens shared by the web app (mirrored in apps/web/src/styles/global.css `@theme`),
 * transactional emails and worker-rendered landing pages.
 */
export const COLORS = {
  paper: '#F5F3EC',
  paper2: '#FAF9F5',
  surface: '#FFFFFF',
  ink: '#17171B',
  ink2: '#2E2E33',
  body: '#45443F',
  muted: '#5B5A57',
  line: '#E2DED3',
  line2: '#C9C4B6',
  sand: '#E9E6DC',
  accent: '#1F6F50',
  accentInk: '#154D38',
  accentSoft: '#E3F0E9',
  amber: '#F2B544',
  warnSoft: '#FBEBC8',
  warnInk: '#6B4A07',
  danger: '#B42318',
  dangerSoft: '#FDECEA',
} as const;

export type ColorToken = keyof typeof COLORS;

/** CSS font stacks. Families are loaded from Google Fonts (see GOOGLE_FONTS_URL). */
export const FONTS = {
  display: "'Bricolage Grotesque', 'IBM Plex Sans', system-ui, sans-serif",
  body: "'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  mono: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  /** System-only stack for landing pages that skip the web-font request. */
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
} as const;

export const GOOGLE_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,700&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@500&display=swap';

/** Border radii in px. */
export const RADII = { sm: 10, md: 14, lg: 16, xl: 20, pill: 999 } as const;

/** Default landing-page theme colour (`content.theme` overrides it per code). */
export const DEFAULT_THEME_COLOR = COLORS.accent;

/** Dark app navigation colours (Dashboard mockup). */
export const NAV_COLORS = {
  bg: COLORS.ink,
  active: COLORS.ink2,
  text: '#FFFFFF',
  textMuted: '#D8D6CF',
  track: '#45454B',
} as const;
