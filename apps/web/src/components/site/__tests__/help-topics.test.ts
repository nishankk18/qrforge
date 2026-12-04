import { ArticleVoteInputSchema, TICKET_TOPICS } from '@qrforge/shared/api';
import { describe, expect, it } from 'vitest';
import {
  HELP_TOPICS,
  HELP_TOPIC_LIST,
  HELP_TOPIC_SLUGS,
  articlePath,
  articleSlugFromId,
  compareArticles,
  isHelpTopicSlug,
  pickPopular,
  pickRelated,
  plansLabel,
  readingMinutes,
  topicNumber,
  voteSlug,
  type ArticleLike,
} from '../help-topics';

describe('topics', () => {
  it('has the 8 SPEC §12 topics in order with their names', () => {
    expect(HELP_TOPIC_SLUGS).toEqual([
      'getting-started',
      'designing',
      'dynamic',
      'landing-pages',
      'analytics',
      'printing',
      'billing',
      'account',
    ]);
    expect(HELP_TOPIC_LIST.map((t) => t.name)).toEqual([
      'Getting started',
      'Designing codes',
      'Dynamic codes',
      'Landing pages',
      'Scan analytics',
      'Printing & downloads',
      'Billing & plans',
      'Team & account',
    ]);
  });

  it('maps every topic to a valid contact-form topic', () => {
    for (const t of HELP_TOPIC_LIST) expect(TICKET_TOPICS).toContain(t.ticketTopic);
  });

  it('numbers topics 01–08 and validates slugs', () => {
    expect(topicNumber('getting-started')).toBe('01');
    expect(topicNumber('account')).toBe('08');
    expect(isHelpTopicSlug('billing')).toBe(true);
    expect(isHelpTopicSlug('nope')).toBe(false);
  });
});

describe('article urls', () => {
  it('uses the last id segment as slug', () => {
    expect(articleSlugFromId('dynamic/change-destination')).toBe('change-destination');
    expect(articleSlugFromId('change-destination')).toBe('change-destination');
    expect(articleSlugFromId('a/b/c.md')).toBe('c');
  });

  it('builds directory-style paths', () => {
    expect(articlePath('dynamic', 'change-destination')).toBe('/help/dynamic/change-destination/');
  });

  it('produces vote slugs the API accepts', () => {
    for (const topic of HELP_TOPIC_SLUGS) {
      const slug = voteSlug(topic, articleSlugFromId(`${topic}/some-article_2`));
      expect(ArticleVoteInputSchema.safeParse({ slug, helpful: true }).success).toBe(true);
    }
  });
});

describe('readingMinutes', () => {
  it('rounds to whole minutes with a minimum of one', () => {
    expect(readingMinutes('')).toBe(1);
    expect(readingMinutes('word '.repeat(450))).toBe(2);
    expect(readingMinutes('word '.repeat(1000))).toBe(5);
  });
  it('ignores code blocks and link targets', () => {
    const md = '```\n' + 'code '.repeat(1000) + '\n```\n[see this](https://example.com/very/long/url)';
    expect(readingMinutes(md)).toBe(1);
  });
});

describe('plansLabel', () => {
  it('names plans in a sentence', () => {
    expect(plansLabel(undefined)).toBeNull();
    expect(plansLabel([])).toBeNull();
    expect(plansLabel(['professional'])).toBe('Professional plan');
    expect(plansLabel(['advanced', 'Professional'])).toBe('Advanced and Professional plans');
    expect(plansLabel(['starter', 'advanced', 'professional', 'starter'])).toBe(
      'Starter, Advanced and Professional plans',
    );
    expect(plansLabel(['Enterprise'])).toBe('Enterprise plan');
  });
});

describe('ordering helpers', () => {
  const a = (topic: ArticleLike['topic'], order: number, title: string, popular = false): ArticleLike => ({
    topic,
    order,
    title,
    popular,
  });
  const articles = [
    a('billing', 1, 'Cancel'),
    a('dynamic', 2, 'Pause', true),
    a('dynamic', 1, 'Change destination', true),
    a('getting-started', 1, 'First code'),
    a('dynamic', 3, 'Passwords'),
    a('printing', 1, 'Sizes', true),
  ];

  it('sorts by topic order, then order', () => {
    expect([...articles].sort(compareArticles).map((x) => x.title)).toEqual([
      'First code',
      'Change destination',
      'Pause',
      'Passwords',
      'Sizes',
      'Cancel',
    ]);
  });

  it('prefers articles flagged popular', () => {
    expect(pickPopular(articles).map((x) => x.title)).toEqual(['Change destination', 'Pause', 'Sizes']);
    expect(pickPopular(articles, 2)).toHaveLength(2);
  });

  it('falls back to the first article of each topic', () => {
    const plain = articles.map((x) => ({ ...x, popular: false }));
    expect(pickPopular(plain).map((x) => x.title)).toEqual([
      'First code',
      'Change destination',
      'Sizes',
      'Cancel',
    ]);
  });

  it('relates the rest of the topic first, then popular articles elsewhere', () => {
    const current = articles[1]; // dynamic / Pause
    const same = (x: ArticleLike, y: ArticleLike) => x.title === y.title;
    expect(pickRelated(articles, current, same).map((x) => x.title)).toEqual([
      'Passwords',
      'Change destination',
      'Sizes',
    ]);
    const lonely = articles[0]; // billing / Cancel: nothing else in its topic
    expect(pickRelated(articles, lonely, same).map((x) => x.title)).toEqual([
      'Change destination',
      'Pause',
      'Sizes',
    ]);
  });

  it('keeps topic metadata consistent', () => {
    for (const slug of HELP_TOPIC_SLUGS) expect(HELP_TOPICS[slug].slug).toBe(slug);
  });
});
