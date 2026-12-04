/** Step 1: pick the QR types to include and download a CSV template; column reference below. */
import { QR_TYPES } from '@qrforge/shared';
import { useState } from 'react';
import { saveBlob } from '../../api/client';
import { choiceTypesPhrase, staticOnlyForSentence } from '../../lib/codeModes';
import {
  BASE_COLUMNS,
  BULK_TYPE_IDS,
  BULK_TYPE_SPECS,
  buildTemplateCsv,
  csvBlob,
  type BulkColumnSpec,
  type BulkTypeId,
} from '../../lib/csv';
import { Button, Card, CardHeader, Chip } from '../../ui';

export function TemplateCard() {
  const [types, setTypes] = useState<BulkTypeId[]>(['url']);
  const toggle = (t: BulkTypeId) =>
    setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));

  const download = () => {
    const list = types.length ? types : (['url'] as BulkTypeId[]);
    saveBlob(csvBlob(buildTemplateCsv(list)), 'qr-codes-template.csv');
  };

  return (
    <Card as="section" aria-labelledby="bulk-template-title">
      <CardHeader
        title={<span id="bulk-template-title">1. Get the template</span>}
        description="Pick the kinds of codes you want to create. The template has the right columns and an example row for each."
      />
      <div role="group" aria-label="QR types in the template" className="flex flex-wrap gap-2">
        {BULK_TYPE_IDS.map((t) => (
          <Chip key={t} selected={types.includes(t)} onClick={() => toggle(t)}>
            {QR_TYPES[t].label}
          </Chip>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button leftIcon="download" onClick={download}>
          Download CSV template
        </Button>
        <p className="text-[13px] text-muted">
          Works with Excel, Numbers and Google Sheets. Save as CSV (UTF-8) when you're done.
        </p>
      </div>

      <details className="mt-5 rounded-card border border-line bg-paper-2">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold text-ink">
          Column reference
        </summary>
        <div className="flex flex-col gap-5 px-4 pb-4">
          <ColumnTable
            title="Every row"
            rows={BASE_COLUMNS.map((c) => ({ column: c.column, hint: c.hint }))}
          />
          {(types.length ? types : BULK_TYPE_IDS).map((t) => (
            <ColumnTable
              key={t}
              title={QR_TYPES[t].label}
              rows={(BULK_TYPE_SPECS[t].columns as BulkColumnSpec[]).map((c) => ({
                column: c.column,
                hint: c.hint,
                required: c.required,
              }))}
            />
          ))}
          <p className="text-[13px] text-muted">
            {staticOnlyForSentence()} Use the mode column to choose for {choiceTypesPhrase()} codes; every
            other type has only one mode.
          </p>
          <p className="text-[13px] text-muted">
            PDF, Images, MP3 and Menu codes need uploads or several sections, so create those one by one.
          </p>
        </div>
      </details>
    </Card>
  );
}

function ColumnTable({
  title,
  rows,
}: {
  title: string;
  rows: { column: string; hint: string; required?: boolean }[];
}) {
  return (
    <div>
      <h3 className="mb-2 font-sans text-sm font-semibold text-ink">{title}</h3>
      <div className="overflow-x-auto rounded-control border border-line bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="bg-paper-2 text-muted">
            <tr>
              <th scope="col" className="w-44 px-3 py-2 font-semibold">
                Column
              </th>
              <th scope="col" className="px-3 py-2 font-semibold">
                What to put in it
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.column} className="border-t border-line">
                <th scope="row" className="px-3 py-2 align-top font-mono text-[13px] font-medium text-ink">
                  {r.column}
                  {r.required && (
                    <span className="ml-1 font-sans text-xs font-normal text-muted">(required)</span>
                  )}
                </th>
                <td className="px-3 py-2 text-body">{r.hint}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
