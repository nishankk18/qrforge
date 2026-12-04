/**
 * Help-center topics (SPEC §12) and pure helpers for help articles. Kept free of `astro:content` so it can be
 * imported by `content.config.ts`, pages and unit tests alike.
 */
import type { TicketTopic } from '@qrforge/shared/api';

export const HELP_TOPIC_SLUGS = [
  'getting-started',
  'designing',
  'dynamic',
  'landing-pages',
  'analytics',
  'printing',
  'billing',
  'account',
] as const;
export type HelpTopicSlug = (typeof HELP_TOPIC_SLUGS)[number];

export interface HelpTopic {
  slug: HelpTopicSlug;
  name: string;
  description: string;
  /** Contact-form topic pre-selected from articles in this topic. */
  ticketTopic: TicketTopic;
}

export const HELP_TOPICS: Record<HelpTopicSlug, HelpTopic> = {
  'getting-started': {
    slug: 'getting-started',
    name: 'Getting started',
    description: 'Your first code, the trial, and the difference between static and dynamic.',
    ticketTopic: 'other',
  },
  designing: {
    slug: 'designing',
    name: 'Designing codes',
    description: 'Colours, logos, frames, and keeping a styled code scannable.',
    ticketTopic: 'design',
  },
  dynamic: {
    slug: 'dynamic',
    name: 'Dynamic codes',
    description: 'Change destinations, pause, expire, passwords, smart redirects and custom domains.',
    ticketTopic: 'scanning',
  },
  'landing-pages': {
    slug: 'landing-pages',
    name: 'Landing pages',
    description: 'Menus, vCards, PDFs, link lists, coupons and feedback pages.',
    ticketTopic: 'other',
  },
  analytics: {
    slug: 'analytics',
    name: 'Scan analytics',
    description: 'Reading your stats, unique scans, exports and UTM tags.',
    ticketTopic: 'other',
  },
  printing: {
    slug: 'printing',
    name: 'Printing & downloads',
    description: 'File formats, minimum sizes, bleed and print checks.',
    ticketTopic: 'design',
  },
  billing: {
    slug: 'billing',
    name: 'Billing & plans',
    description: 'Trials, upgrades, yearly billing, invoices, VAT and cancelling.',
    ticketTopic: 'billing',
  },
  account: {
    slug: 'account',
    name: 'Team & account',
    description: 'Invites, roles, signing in, security and deleting data.',
    ticketTopic: 'account',
  },
};

export const HELP_TOPIC_LIST: readonly HelpTopic[] = HELP_TOPIC_SLUGS.map((slug) => HELP_TOPICS[slug]);

export function isHelpTopicSlug(value: unknown): value is HelpTopicSlug {
  return typeof value === 'string' && (HELP_TOPIC_SLUGS as readonly string[]).includes(value);
}

/** "01" … "08" (topic cards). */
export function topicNumber(slug: HelpTopicSlug): string {
  return String(HELP_TOPIC_SLUGS.indexOf(slug) + 1).padStart(2, '0');
}

export function topicPath(slug: HelpTopicSlug): string {
  return `/help/${slug}/`;
}

/**
 * URL slug of an article from its content-collection id. Files may live in topic folders
 * (`dynamic/change-destination`) or flat (`change-destination`); only the last segment is used because the topic
 * comes from frontmatter.
 */
export function articleSlugFromId(id: string): string {
  const parts = id.split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? id;
  return last.replace(/\.(md|mdx)$/i, '');
}

export function articlePath(topic: HelpTopicSlug, slug: string): string {
  return `/help/${topic}/${slug}/`;
}

/** Slug sent to POST /api/support/votes (`<topic>/<slug>`, matches ArticleVoteInputSchema). */
export function voteSlug(topic: HelpTopicSlug, slug: string): string {
  return `${topic}/${slug}`;
}

/** Whole minutes at ~200 words per minute (at least 1). Markdown syntax is stripped roughly. */
export function readingMinutes(markdown: string): number {
  const text = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#>*_`~|-]/g, ' ');
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

const PLAN_LABELS: Record<string, string> = {
  starter: 'Starter',
  advanced: 'Advanced',
  professional: 'Professional',
};

/**
 * "Starter, Advanced and Professional plans" / "Professional plan" from an article's `plans` frontmatter.
 * Unknown values are shown as written; duplicates are dropped.
 */
export function plansLabel(plans: readonly string[] | undefined): string | null {
  if (!plans || plans.length === 0) return null;
  const names = [
    ...new Set(plans.map((p) => PLAN_LABELS[p.trim().toLowerCase()] ?? p.trim()).filter(Boolean)),
  ];
  if (names.length === 0) return null;
  const list =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${list} ${names.length === 1 ? 'plan' : 'plans'}`;
}

/** Minimal shape of a help article used by the ordering helpers. */
export interface ArticleLike {
  topic: HelpTopicSlug;
  order: number;
  title: string;
  popular?: boolean;
}

/** Topic order first, then `order`, then title. */
export function compareArticles(a: ArticleLike, b: ArticleLike): number {
  return (
    HELP_TOPIC_SLUGS.indexOf(a.topic) - HELP_TOPIC_SLUGS.indexOf(b.topic) ||
    a.order - b.order ||
    a.title.localeCompare(b.title)
  );
}

/**
 * Popular articles for the help home: the ones flagged `popular`, else the first article of each topic, capped at
 * `limit`.
 */
export function pickPopular<T extends ArticleLike>(articles: readonly T[], limit = 6): T[] {
  const sorted = [...articles].sort(compareArticles);
  const flagged = sorted.filter((a) => a.popular);
  if (flagged.length > 0) return flagged.slice(0, limit);
  const firstPerTopic: T[] = [];
  for (const slug of HELP_TOPIC_SLUGS) {
    const first = sorted.find((a) => a.topic === slug);
    if (first) firstPerTopic.push(first);
  }
  return firstPerTopic.slice(0, limit);
}

/**
 * Related articles: the rest of the same topic (in order), topped up with popular articles from other topics.
 * `isSame` identifies the current article.
 */
export function pickRelated<T extends ArticleLike>(
  articles: readonly T[],
  current: T,
  isSame: (a: T, b: T) => boolean,
  limit = 3,
): T[] {
  const sorted = [...articles].sort(compareArticles);
  const sameTopic = sorted.filter((a) => a.topic === current.topic && !isSame(a, current));
  // prefer the articles right after the current one, then the ones before it
  const idx = sorted.findIndex((a) => isSame(a, current));
  const after = sameTopic.filter((a) => sorted.indexOf(a) > idx);
  const before = sameTopic.filter((a) => sorted.indexOf(a) < idx);
  const picked = [...after, ...before].slice(0, limit);
  if (picked.length < limit) {
    for (const a of sorted) {
      if (picked.length >= limit) break;
      if (a.popular && a.topic !== current.topic && !picked.includes(a)) picked.push(a);
    }
  }
  return picked;
}
