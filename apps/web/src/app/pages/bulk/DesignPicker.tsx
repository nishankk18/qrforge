/** Step 4: one design for every code in the file — the brand kit, the standard look or a saved template. */
import { DEFAULT_DESIGN, type Design, type DesignTemplate, type ListResponse } from '@qrforge/shared';
import { useQuery } from '@tanstack/react-query';
import { SHORT_URL, api, queryKeys } from '../../api/client';
import { QrPreview } from '../../components/preview/QrPreview';
import { useMeData } from '../../shell';
import { Card, CardHeader, RadioCards, Skeleton, type RadioCardOption } from '../../ui';

/** Sample payload so previews look like a real short link. */
export const SAMPLE_PAYLOAD = `${SHORT_URL}/Ab3dE7x`;

export type DesignChoice = 'brand' | 'default' | `template:${string}`;

export function useDesignOptions(): {
  options: { value: DesignChoice; name: string; design: Design; note?: string }[];
  loading: boolean;
} {
  const me = useMeData();
  const templates = useQuery({
    queryKey: queryKeys.templates,
    queryFn: ({ signal }) => api.get<ListResponse<DesignTemplate>>('/templates', undefined, { signal }),
    staleTime: 60_000,
  });
  const options: { value: DesignChoice; name: string; design: Design; note?: string }[] = [];
  if (me.org.brandDesign) {
    options.push({
      value: 'brand',
      name: 'Brand kit',
      design: me.org.brandDesign,
      note: 'Your workspace default',
    });
  }
  options.push({ value: 'default', name: 'Standard', design: DEFAULT_DESIGN, note: 'Black on white' });
  for (const t of templates.data?.items ?? []) {
    options.push({ value: `template:${t.id}`, name: t.name, design: t.design, note: 'Saved template' });
  }
  return { options, loading: templates.isPending };
}

export function DesignPicker({
  value,
  onChange,
  disabled,
}: {
  value: DesignChoice;
  onChange: (choice: DesignChoice, design: Design) => void;
  disabled?: boolean;
}) {
  const { options, loading } = useDesignOptions();
  const radio: RadioCardOption<DesignChoice>[] = options.map((o) => ({
    value: o.value,
    disabled,
    label: (
      <span className="flex items-center gap-3">
        <QrPreview payload={SAMPLE_PAYLOAD} design={o.design} size={56} label={`${o.name} preview`} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold text-ink">{o.name}</span>
          {o.note && <span className="text-[13px] font-normal text-muted">{o.note}</span>}
        </span>
      </span>
    ),
  }));
  return (
    <Card as="section" aria-labelledby="bulk-design-title">
      <CardHeader
        title={<span id="bulk-design-title">4. Choose a design</span>}
        description="Every code in this file gets the same look. You can change single codes later."
      />
      <RadioCards<DesignChoice>
        label="Design"
        labelHidden
        columns={3}
        compact
        value={value}
        onChange={(v) => {
          const o = options.find((x) => x.value === v);
          if (o) onChange(v, o.design);
        }}
        options={radio}
      />
      {loading && (
        <div className="mt-3 flex gap-3" aria-hidden="true">
          <Skeleton width={180} height={72} rounded="lg" />
          <Skeleton width={180} height={72} rounded="lg" />
        </div>
      )}
    </Card>
  );
}
