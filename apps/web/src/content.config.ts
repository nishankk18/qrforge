/**
 * Content collections (content layer API).
 *
 * `help` — help-center articles written as Markdown in `src/content/help/**` (owned by WEB-HELP). Articles may sit in
 * topic folders or flat; the URL is `/help/<topic>/<file name>/` and the topic always comes from frontmatter.
 *
 * Frontmatter:
 *   title: string            page title / h1
 *   description: string      meta description + list teaser
 *   topic: one of HELP_TOPIC_SLUGS
 *   order: number            position inside the topic (ascending)
 *   popular?: boolean        listed under "Popular articles" on /help (default false)
 *   updated: date            shown as "Updated …" and used for Article JSON-LD
 *   plans?: string[]         e.g. [starter, advanced, professional] — shown under the title
 */
import { glob } from 'astro/loaders';
import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { HELP_TOPIC_SLUGS } from './components/site/help-topics';

const help = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/help' }),
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    topic: z.enum(HELP_TOPIC_SLUGS),
    order: z.number(),
    popular: z.boolean().default(false),
    updated: z.coerce.date(),
    plans: z.array(z.string()).optional(),
  }),
});

export const collections = { help };
