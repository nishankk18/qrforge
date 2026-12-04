/** Tabs: the panel is a keyboard stop, so it must keep a visible focus ring (WCAG 2.4.7). */
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TabPanel, Tabs } from '../src/app/ui';

function panelTag(html: string): string {
  const tag = html.match(/<div[^>]*role="tabpanel"[^>]*>/)?.[0];
  if (!tag) throw new Error('no tabpanel rendered');
  return tag;
}

describe('TabPanel focus ring', () => {
  it('is focusable and does not remove the global :focus-visible outline', () => {
    const html = renderToString(
      <Tabs
        label="Code settings"
        id="t"
        value="content"
        items={[
          { id: 'content', label: 'Content', panel: <p>Content form</p> },
          { id: 'design', label: 'Design', panel: <p>Design form</p> },
        ]}
      />,
    );
    const tag = panelTag(html);
    expect(tag).toContain('tabindex="0"');
    expect(tag).toContain('aria-labelledby="t-tab-content"');
    expect(tag).not.toMatch(/outline-none|outline-0|outline-hidden/);
  });

  it('keeps the ring for standalone panels with their own classes', () => {
    const tag = panelTag(
      renderToString(
        <TabPanel tabsId="codes" id="all" className="-mt-2 flex flex-col gap-4">
          <p>List</p>
        </TabPanel>,
      ),
    );
    expect(tag).toContain('-mt-2 flex flex-col gap-4');
    expect(tag).not.toMatch(/outline-none|outline-0|outline-hidden/);
  });
});
