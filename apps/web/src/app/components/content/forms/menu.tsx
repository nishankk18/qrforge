/**
 * Menu form: business details, currency, and a sections → items editor (add / remove / reorder, tags).
 */
import { useEffect, useState } from 'react';
import { Button, Field, Input, cn } from '../../../ui';
import { FileUpload } from '../FileUpload';
import { arr, FormSection, Row, RowToolbar, str, TextAreaField, TextField, type FormCtx } from '../fields';
import { errorsUnder, moveItem, removeItem } from '../model';
import { autoPrefixUrl } from './basic';

const CURRENCY_SUGGESTIONS = ['$', '€', '£', '¥', '₹', 'CHF', 'kr', 'zł', 'A$', 'C$'];
const MAX_SECTIONS = 30;
const MAX_ITEMS = 100;

type Item = { name?: string; description?: string; price?: string; tags?: string[] };
type Section = { name?: string; items?: Item[] };

/** Comma-separated tags with a local draft so typing "vegan, " doesn't lose the trailing separator. */
function TagsInput({
  value,
  onChange,
  disabled,
  label,
  error,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
  label: string;
  error?: string;
}) {
  const [draft, setDraft] = useState(value.join(', '));
  const parse = (s: string) =>
    s
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 8);
  // Resync only when the list changes from outside (not while the draft already represents it).
  useEffect(() => {
    if (parse(draft).join('|') !== value.join('|')) setDraft(value.join(', '));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.join('|')]);
  return (
    <Field label={label} hint="Separate with commas, e.g. vegan, spicy" error={error}>
      <Input
        value={draft}
        disabled={disabled}
        placeholder="vegan, gluten-free"
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(parse(e.target.value));
        }}
      />
    </Field>
  );
}

export function MenuForm({ ctx }: { ctx: FormCtx }) {
  const sections = arr<Section>(ctx.value, 'sections');
  const currency = str(ctx.value, 'currency');

  const setSections = (next: Section[]) => ctx.set('sections', next);
  const addSection = () =>
    setSections([...sections, { name: '', items: [{ name: '', description: '', price: '' }] }]);

  return (
    <>
      <FormSection title="Business">
        <TextField ctx={ctx} path="businessName" label="Business name" required maxLength={120} placeholder="Cafe Aurora" />
        <Row>
          <TextField ctx={ctx} path="title" label="Menu title" maxLength={120} placeholder="Spring menu" />
          <TextField ctx={ctx} path="hours" label="Opening hours" maxLength={300} placeholder="Mon–Sat 8:00–22:00" />
        </Row>
        <Row>
          <TextField
            ctx={ctx}
            path="phone"
            label="Phone for bookings"
            type="tel"
            inputMode="tel"
            maxLength={32}
            placeholder="+1 555 010 0200"
          />
          <TextField
            ctx={ctx}
            path="mapsUrl"
            label="Directions link"
            inputMode="url"
            maxLength={2048}
            placeholder="https://maps.google.com/…"
            onBlurValue={autoPrefixUrl}
          />
        </Row>
        <Field
          label="Currency"
          hint="Shown before each price. Leave empty to show prices as typed."
          error={ctx.errors.currency}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={currency}
              maxLength={8}
              disabled={ctx.disabled}
              data-path="currency"
              className="w-24"
              onChange={(e) => ctx.set('currency', e.target.value)}
            />
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Common currencies">
              {CURRENCY_SUGGESTIONS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={currency === c}
                  disabled={ctx.disabled}
                  onClick={() => ctx.set('currency', c)}
                  className={cn(
                    'inline-flex h-9 min-w-9 items-center justify-center rounded-control border px-2 text-sm',
                    currency === c ? 'border-ink bg-ink text-white' : 'border-line-2 bg-surface text-ink hover:border-ink/40',
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        </Field>
        <FileUpload
          purpose="image"
          kind="image"
          label="Logo (optional)"
          fileKey={str(ctx.value, 'logoKey') || null}
          fileName="Logo"
          buttonLabel="Upload your logo"
          disabled={ctx.disabled}
          error={ctx.errors.logoKey}
          onUploaded={(res) => ctx.set('logoKey', res.key)}
          onRemove={() => ctx.set('logoKey', undefined)}
        />
      </FormSection>

      <FormSection
        title="Menu"
        description="Group dishes into sections like Starters, Mains and Drinks."
        aside={
          <span className="tabular text-[13px] text-muted">
            {sections.length} section{sections.length === 1 ? '' : 's'}
          </span>
        }
      >
        {ctx.errors.sections && <p className="text-[13px] text-danger">{ctx.errors.sections}</p>}
        {sections.map((section, si) => {
          const items = Array.isArray(section.items) ? section.items : [];
          const sectionHasErrors = errorsUnder(ctx.errors, `sections.${si}`).length > 0;
          const sectionLabel = section.name?.trim() || `section ${si + 1}`;
          return (
            <section
              key={si}
              aria-label={`Section ${si + 1}`}
              className={cn(
                'flex flex-col gap-4 rounded-panel border bg-surface p-4',
                sectionHasErrors ? 'border-danger/50' : 'border-line',
              )}
            >
              <div className="flex items-start gap-2">
                <TextField
                  ctx={ctx}
                  path={`sections.${si}.name`}
                  label={`Section ${si + 1} name`}
                  required
                  maxLength={80}
                  placeholder={si === 0 ? 'Starters' : 'Mains'}
                  className="min-w-0 flex-1"
                />
                <div className="pt-7">
                  <RowToolbar
                    group="sections"
                    index={si}
                    count={sections.length}
                    itemLabel={sectionLabel}
                    minRows={1}
                    disabled={ctx.disabled}
                    onMove={(from, to) => setSections(moveItem(sections, from, to))}
                    onRemove={(idx) => setSections(removeItem(sections, idx))}
                  />
                </div>
              </div>

              <ol className="m-0 flex list-none flex-col gap-3 p-0">
                {items.map((item, ii) => {
                  const base = `sections.${si}.items.${ii}`;
                  return (
                    <li key={ii} className="flex flex-col gap-3 rounded-card border border-line bg-paper-2 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-sm font-semibold text-ink">
                          {item.name?.trim() || `Dish ${ii + 1}`}
                        </span>
                        <RowToolbar
                          group={`items-${si}`}
                          index={ii}
                          count={items.length}
                          itemLabel={item.name?.trim() || `dish ${ii + 1}`}
                          disabled={ctx.disabled}
                          onMove={(from, to) => ctx.set(`sections.${si}.items`, moveItem(items, from, to))}
                          onRemove={(idx) => ctx.set(`sections.${si}.items`, removeItem(items, idx))}
                        />
                      </div>
                      <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
                        <TextField ctx={ctx} path={`${base}.name`} label="Dish" required maxLength={120} />
                        <TextField
                          ctx={ctx}
                          path={`${base}.price`}
                          label="Price"
                          maxLength={20}
                          inputMode="decimal"
                          placeholder="12.50"
                        />
                      </div>
                      <TextAreaField ctx={ctx} path={`${base}.description`} label="Description" maxLength={300} rows={2} />
                      <TagsInput
                        label="Tags"
                        value={Array.isArray(item.tags) ? item.tags : []}
                        disabled={ctx.disabled}
                        error={errorsUnder(ctx.errors, `${base}.tags`)[0]}
                        onChange={(tags) => ctx.set(`${base}.tags`, tags.length ? tags : undefined)}
                      />
                    </li>
                  );
                })}
              </ol>
              {items.length < MAX_ITEMS && (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon="plus"
                  className="self-start"
                  disabled={ctx.disabled}
                  onClick={() => ctx.set(`sections.${si}.items`, [...items, { name: '', description: '', price: '' }])}
                >
                  Add dish to {sectionLabel}
                </Button>
              )}
            </section>
          );
        })}
        {sections.length < MAX_SECTIONS && (
          <Button variant="outline" size="sm" leftIcon="plus" className="self-start" disabled={ctx.disabled} onClick={addSection}>
            Add section
          </Button>
        )}
      </FormSection>
    </>
  );
}
