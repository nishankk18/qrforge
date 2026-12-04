/**
 * Step 3: default type/mode for rows that leave them empty, and which column of the file feeds which field.
 * Only the columns relevant to the types in the file are listed.
 */
import { QR_TYPES, type QrMode } from '@qrforge/shared';
import { choiceTypesPhrase } from '../../lib/codeModes';
import {
  BASE_COLUMNS,
  BULK_TYPE_IDS,
  BULK_TYPE_SPECS,
  type BulkColumnSpec,
  type BulkTypeId,
  type ColumnMapping,
} from '../../lib/csv';
import { Card, CardHeader, Field, Select } from '../../ui';

const hintFor = (column: string, types: readonly BulkTypeId[]): string => {
  const base = BASE_COLUMNS.find((c) => c.column === column);
  if (base) return base.hint;
  const hits = types
    .map((t) => ({ t, c: (BULK_TYPE_SPECS[t].columns as BulkColumnSpec[]).find((c) => c.column === column) }))
    .filter((x): x is { t: BulkTypeId; c: BulkColumnSpec } => !!x.c);
  if (hits.length === 1) return `${QR_TYPES[hits[0].t].label}: ${hits[0].c.hint}`;
  return hits.map((h) => `${QR_TYPES[h.t].label}: ${h.c.hint}`).join(' ');
};

export function MappingCard({
  headers,
  columns,
  types,
  mapping,
  onMappingChange,
  defaultType,
  onDefaultTypeChange,
  defaultMode,
  onDefaultModeChange,
  disabled,
}: {
  headers: readonly string[];
  /** Columns to show (base + the types in the file). */
  columns: readonly string[];
  types: readonly BulkTypeId[];
  mapping: ColumnMapping;
  onMappingChange: (mapping: ColumnMapping) => void;
  defaultType: BulkTypeId;
  onDefaultTypeChange: (t: BulkTypeId) => void;
  defaultMode: QrMode | 'auto';
  onDefaultModeChange: (m: QrMode | 'auto') => void;
  disabled?: boolean;
}) {
  const used = new Set(Object.values(mapping).filter(Boolean));
  const unused = headers.filter((h) => !used.has(h));
  return (
    <Card as="section" aria-labelledby="bulk-mapping-title">
      <CardHeader
        title={<span id="bulk-mapping-title">3. Match your columns</span>}
        description="We matched what we could. Check each field reads from the right column of your file."
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Type for rows without one" hint="Used when the type column is empty or missing.">
          <Select
            value={defaultType}
            onChange={(e) => onDefaultTypeChange(e.target.value as BulkTypeId)}
            disabled={disabled}
          >
            {BULK_TYPE_IDS.map((t) => (
              <option key={t} value={t}>
                {QR_TYPES[t].label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Mode for rows without one"
          hint={`Only ${choiceTypesPhrase()} codes can be either. Other types always use their only mode. Dynamic codes can be edited and tracked after printing.`}
        >
          <Select
            value={defaultMode}
            onChange={(e) => onDefaultModeChange(e.target.value as QrMode | 'auto')}
            disabled={disabled}
          >
            <option value="auto">The type's usual mode</option>
            <option value="dynamic">Dynamic</option>
            <option value="static">Static</option>
          </Select>
        </Field>
      </div>

      <div className="mt-5 overflow-x-auto rounded-card border border-line">
        <table className="w-full min-w-[560px] text-left text-sm">
          <caption className="sr-only">Column matching</caption>
          <thead className="bg-paper-2 text-muted">
            <tr>
              <th scope="col" className="w-40 px-4 py-2.5 font-semibold">
                Field
              </th>
              <th scope="col" className="w-64 px-3 py-2.5 font-semibold">
                Column in your file
              </th>
              <th scope="col" className="px-4 py-2.5 font-semibold">
                What it's for
              </th>
            </tr>
          </thead>
          <tbody>
            {columns.map((column) => {
              const id = `map-${column}`;
              return (
                <tr key={column} className="border-t border-line">
                  <th scope="row" className="px-4 py-2 align-middle font-normal">
                    <label htmlFor={id} className="font-mono text-[13px] font-medium text-ink">
                      {column}
                    </label>
                  </th>
                  <td className="px-3 py-2">
                    <Select
                      id={id}
                      value={mapping[column] ?? ''}
                      disabled={disabled}
                      onChange={(e) => onMappingChange({ ...mapping, [column]: e.target.value || null })}
                    >
                      <option value="">Not in my file</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-4 py-2 text-[13px] text-body">{hintFor(column, types)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {unused.length > 0 && <p className="mt-3 text-[13px] text-muted">Not used: {unused.join(', ')}.</p>}
    </Card>
  );
}
