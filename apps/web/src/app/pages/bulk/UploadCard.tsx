/** Step 2: choose or drop a CSV file; parsed with papaparse (lib/csv). */
import { formatBytes, formatNumber } from '@qrforge/shared';
import { useRef, useState, type DragEvent } from 'react';
import { BULK_FILE_MAX_ROWS, parseCsv, type ParsedCsv } from '../../lib/csv';
import { Button, Card, CardHeader, Icon, cn } from '../../ui';

const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface LoadedFile {
  name: string;
  size: number;
  parsed: ParsedCsv;
}

export function UploadCard({
  file,
  onLoaded,
  onClear,
  disabled,
}: {
  file: LoadedFile | null;
  onLoaded: (file: LoadedFile) => void;
  onClear: () => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const read = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (!/\.(csv|txt)$/i.test(f.name) && !/^text\//.test(f.type)) {
      setError('Choose a .csv file. In Excel or Sheets use File → Save as / Download → CSV.');
      return;
    }
    if (f.size > MAX_FILE_BYTES) {
      setError(`This file is ${formatBytes(f.size)}. Keep it under ${formatBytes(MAX_FILE_BYTES)}.`);
      return;
    }
    setReading(true);
    try {
      const parsed = parseCsv(await f.text());
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        setError('This file has no rows. Keep the header row and add one row per code.');
        return;
      }
      onLoaded({ name: f.name, size: f.size, parsed });
    } catch {
      setError('We could not read this file. Save it as CSV (UTF-8) and try again.');
    } finally {
      setReading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!disabled) void read(e.dataTransfer.files?.[0]);
  };

  return (
    <Card as="section" aria-labelledby="bulk-upload-title">
      <CardHeader title={<span id="bulk-upload-title">2. Upload your file</span>} />
      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv,text/plain"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => void read(e.target.files?.[0])}
      />
      {file ? (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-paper-2 px-4 py-3">
          <Icon name="file-text" size={22} className="text-accent" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-ink">{file.name}</p>
            <p className="text-[13px] text-muted">
              {formatNumber(file.parsed.rows.length)} {file.parsed.rows.length === 1 ? 'row' : 'rows'} ·{' '}
              {file.parsed.headers.length} columns · {formatBytes(file.size)}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => inputRef.current?.click()} disabled={disabled}>
            Choose another file
          </Button>
          <Button variant="ghost" size="sm" onClick={onClear} disabled={disabled}>
            Remove
          </Button>
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            'flex flex-col items-center gap-3 rounded-card border-2 border-dashed px-6 py-10 text-center transition-colors',
            dragging ? 'border-accent bg-accent-soft/50' : 'border-line-2 bg-paper-2',
          )}
        >
          <Icon name="upload" size={28} className="text-body" />
          <p className="text-[15px] text-body">Drop your CSV file here, or</p>
          <Button onClick={() => inputRef.current?.click()} loading={reading} disabled={disabled}>
            Choose a CSV file
          </Button>
          <p className="text-[13px] text-muted">
            Up to {formatNumber(BULK_FILE_MAX_ROWS)} rows and {formatBytes(MAX_FILE_BYTES)}.
          </p>
        </div>
      )}
      {file && file.parsed.truncated > 0 && (
        <p className="mt-3 flex items-center gap-1.5 text-[13px] text-warn-ink">
          <Icon name="alert" size={16} />
          Only the first {formatNumber(BULK_FILE_MAX_ROWS)} rows are used. Split the rest into another file.
        </p>
      )}
      {file && file.parsed.errors.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 text-[13px] text-warn-ink">
          {file.parsed.errors.map((e) => (
            <li key={e} className="flex items-center gap-1.5">
              <Icon name="alert" size={16} />
              {e}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-3 flex items-center gap-1.5 text-sm text-danger">
          <Icon name="alert" size={16} />
          {error}
        </p>
      )}
    </Card>
  );
}
