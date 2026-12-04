/**
 * Inline stroke icons for landing pages (24×24, currentColor, aria-hidden). Kept tiny: pages only include the icons
 * they use. Social icons are simple generic glyphs, not brand logos — the network name is always shown next to them.
 */
import type { SocialNetwork } from '@qrforge/shared';

const PATHS = {
  pause:
    '<rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  alert: '<path d="M12 3l9.5 17H2.5z"/><path d="M12 10v4M12 17.5v.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  phone:
    '<path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16.5 16.5 0 0 1 4.5 5.5a2 2 0 0 1 2-2z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5L12 13l8.5-6.5"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  note: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
  apple:
    '<path d="M16 13.5c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9s-1.9-.9-3.1-.8A4.6 4.6 0 0 0 4 10.7c-1.7 2.9-.4 7.2 1.2 9.6.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3a10 10 0 0 0 1.3-2.6A3.9 3.9 0 0 1 16 13.5zM13.7 6.6a3.9 3.9 0 0 0 .9-2.9 4 4 0 0 0-2.6 1.4 3.8 3.8 0 0 0-.9 2.8 3.3 3.3 0 0 0 2.6-1.3z"/>',
  play: '<path d="M5 3.5l14 8.5-14 8.5z"/>',
  smartphone: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  chevronLeft: '<path d="M15 5l-7 7 7 7"/>',
  chevronRight: '<path d="M9 5l7 7-7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  star: '<path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.4l-5.6 2.9 1.1-6.2L3 9.7l6.2-.9z"/>',
  // ── social (generic glyphs)
  instagram:
    '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><path d="M17 7h.01"/>',
  facebook:
    '<path d="M14.5 21v-7.5h2.5l.5-3h-3V8.8c0-.9.4-1.8 1.8-1.8h1.4V4.3A17 17 0 0 0 15.2 4c-2.4 0-3.9 1.4-3.9 4v2.5H8.8v3h2.5V21"/>',
  tiktok: '<path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5"/><path d="M14 3a5 5 0 0 0 5 5"/>',
  x: '<path d="M4 4l16 16M20 4L4 20"/>',
  linkedin:
    '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M8 10.5V16M8 7.5v.01M11.5 16v-5.5M11.5 13a2.5 2.5 0 0 1 5 0v3"/>',
  youtube: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.5l4.5 2.5-4.5 2.5z"/>',
  pinterest:
    '<circle cx="12" cy="12" r="9"/><path d="M10.5 20l1.8-7.5M9.5 13.5c-1.8-2.8.2-6 3.2-6 2.5 0 4 1.6 4 3.7 0 2.4-1.3 4.3-3.2 4.3-1 0-1.8-.8-1.5-1.8"/>',
  snapchat:
    '<path d="M12 3.5c3 0 4.8 2.2 4.8 5v2.3l1.9.6-1.2 1.6 2 1.8c-1 .8-2.3 1-3.2 1.1L15.7 18H8.3l-.6-2.1c-.9-.1-2.2-.3-3.2-1.1l2-1.8-1.2-1.6 1.9-.6V8.5c0-2.8 1.8-5 4.8-5z"/>',
  threads:
    '<path d="M16.5 11.2c-.4-2.6-2.2-3.7-4.3-3.7-2.3 0-3.7 1.4-3.7 1.4M8.8 14.3c.2 1.4 1.4 2.3 3.1 2.3 2.2 0 3.3-1.3 3.3-3.5 0-1.6-1.4-2.3-3.1-2.3-2.4 0-3.4 1.2-3.3 2.4"/><path d="M19.5 9C18.4 5.4 15.6 3.5 12 3.5 7 3.5 4.5 7 4.5 12s2.5 8.5 7.5 8.5c3.9 0 6.8-2.3 6.8-5.3"/>',
  whatsapp:
    '<path d="M4 20l1.2-4A8.5 8.5 0 1 1 8.4 19z"/><path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.5-2-1-1 1a4.5 4.5 0 0 1-2.5-2.5l1-1-1-2z"/>',
  telegram: '<path d="M21 4L3 11l6 2.5L18 7l-7 8 6.5 5z"/>',
  github:
    '<path d="M9 19c-4 1.3-4-2-6-2.5M15 21v-3.5a3 3 0 0 0-.9-2.4c3-.3 6-1.4 6-6.4A5 5 0 0 0 18.7 5a4.6 4.6 0 0 0-.1-3.5s-1.1-.3-3.6 1.4a12.3 12.3 0 0 0-6 0C6.5 1.2 5.4 1.5 5.4 1.5A4.6 4.6 0 0 0 5.3 5 5 5 0 0 0 4 8.7c0 5 3 6.1 6 6.4a3 3 0 0 0-.9 2.3V21"/>',
  discord:
    '<path d="M8 17l-1.5 2.5C4 18.5 2.5 17 2.5 17 2.5 11 4 7 4 7a13 13 0 0 1 4.5-2l.7 1.5a13 13 0 0 1 5.6 0l.7-1.5A13 13 0 0 1 20 7s1.5 4 1.5 10c0 0-1.5 1.5-4 2.5L16 17"/><circle cx="9" cy="12.5" r="1.3"/><circle cx="15" cy="12.5" r="1.3"/>',
  twitch: '<path d="M4.5 3.5h15v11l-4 4h-4l-3 3v-3h-4z"/><path d="M11 8v4M15.5 8v4"/>',
  spotify:
    '<circle cx="12" cy="12" r="9"/><path d="M7.5 9.5c3-1 6.5-.7 9 .8M8 12.8c2.5-.7 5.2-.4 7.3.8M8.5 15.8c2-.5 4-.3 5.7.6"/>',
} as const;

export type IconName = keyof typeof PATHS;

/** Inline SVG icon (decorative). */
export function icon(name: IconName, size = 20): string {
  return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;
}

const SOCIAL_ICON: Partial<Record<SocialNetwork, IconName>> = {
  instagram: 'instagram',
  facebook: 'facebook',
  tiktok: 'tiktok',
  x: 'x',
  linkedin: 'linkedin',
  youtube: 'youtube',
  pinterest: 'pinterest',
  snapchat: 'snapchat',
  threads: 'threads',
  whatsapp: 'whatsapp',
  telegram: 'telegram',
  github: 'github',
  discord: 'discord',
  twitch: 'twitch',
  spotify: 'spotify',
  website: 'globe',
  other: 'link',
};

/** Icon for a social network (unknown → link). */
export function socialIcon(network: string, size = 22): string {
  return icon(SOCIAL_ICON[network as SocialNetwork] ?? 'link', size);
}
