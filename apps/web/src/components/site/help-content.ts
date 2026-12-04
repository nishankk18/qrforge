/**
 * Loads help articles from the `help` content collection and adds the derived fields every help page needs.
 * Build-time only (imports `astro:content`).
 */
import { getCollection, type CollectionEntry } from 'astro:content';
import {
  HELP_TOPICS,
  articlePath,
  articleSlugFromId,
  compareArticles,
  readingMinutes,
  type HelpTopic,
  type HelpTopicSlug,
} from './help-topics';

export interface HelpArticle {
  entry: CollectionEntry<'help'>;
  /** URL segment (file name). */
  slug: string;
  topic: HelpTopicSlug;
  topicInfo: HelpTopic;
  title: string;
  description: string;
  order: number;
  popular: boolean;
  updated: Date;
  plans?: string[];
  path: string;
  minutes: number;
}

let cache: Promise<HelpArticle[]> | null = null;

/**
 * Every help article, sorted by topic then `order`. Duplicate topic/slug pairs fail the build loudly.
 * Cached for the build (dozens of pages ask for the list); never cached in `astro dev`, so edits show up.
 */
export function getHelpArticles(): Promise<HelpArticle[]> {
  if (import.meta.env.DEV) return loadArticles();
  cache ??= loadArticles();
  return cache;
}

async function loadArticles(): Promise<HelpArticle[]> {
  const entries = await getCollection('help');
  const articles = entries.map((entry): HelpArticle => {
    const slug = articleSlugFromId(entry.id);
    const { topic } = entry.data;
    return {
      entry,
      slug,
      topic,
      topicInfo: HELP_TOPICS[topic],
      title: entry.data.title,
      description: entry.data.description,
      order: entry.data.order,
      popular: entry.data.popular,
      updated: entry.data.updated,
      plans: entry.data.plans,
      path: articlePath(topic, slug),
      minutes: readingMinutes(entry.body ?? ''),
    };
  });
  const seen = new Map<string, string>();
  for (const a of articles) {
    const other = seen.get(a.path);
    if (other) throw new Error(`Help articles "${other}" and "${a.entry.id}" both map to ${a.path}`);
    seen.set(a.path, a.entry.id);
  }
  return articles.sort(compareArticles);
}

export function sameArticle(a: HelpArticle, b: HelpArticle): boolean {
  return a.path === b.path;
}

/** "September 26, 2026" (formatted at build time in UTC so the date never shifts by time zone). */
export function formatUpdated(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}
