/**
 * File upload control (click or drag & drop) with client-side type/size checks, progress, cancel, preview,
 * replace and remove. Uploads go to POST /api/uploads via `uploadFile()` and return an R2 key.
 *
 *   <FileUpload purpose="pdf" label="PDF file" fileKey={key} fileName={name}
 *     onUploaded={(res, file) => …} onRemove={() => …} error={errors.fileKey} />
 */
import { UPLOAD_RULES, checkUpload, type UploadPurpose, type UploadResult } from '@qrforge/shared/api';
import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { errorMessage, fileUrl, uploadFile } from '../../api/client';
import { Button, Icon, ProgressBar, cn, type IconName } from '../../ui';

export type UploadKind = 'image' | 'file' | 'audio' | 'video';

export interface FileUploadProps {
  purpose: UploadPurpose;
  label: string;
  /** Extra hint under the drop zone (the allowed types/sizes are always shown). */
  hint?: string;
  /** Current file's R2 key ('' / null = none). */
  fileKey?: string | null;
  /** Display name of the current file. */
  fileName?: string | null;
  kind?: UploadKind;
  /** Called once per uploaded file. */
  onUploaded: (result: UploadResult, file: File) => void;
  onRemove?: () => void;
  error?: string | null;
  disabled?: boolean;
  /** Allow picking several files at once (they upload one after another). */
  multiple?: boolean;
  /** Text of the empty drop zone. */
  buttonLabel?: string;
  /** Hide the preview of the current file (e.g. galleries render their own). */
  hidePreview?: boolean;
  className?: string;
}

const KIND_ICON: Record<UploadKind, IconName> = {
  image: 'image',
  file: 'file-text',
  audio: 'music',
  video: 'video',
};

interface UploadState {
  name: string;
  progress: number;
  /** 1-based index / total when several files upload. */
  index: number;
  total: number;
}

export function FileUpload({
  purpose,
  label,
  hint,
  fileKey,
  fileName,
  kind = 'file',
  onUploaded,
  onRemove,
  error,
  disabled,
  multiple,
  buttonLabel,
  hidePreview,
  className,
}: FileUploadProps) {
  const autoId = useId();
  const base = `up${autoId.replace(/:/g, '')}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState<UploadState | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const rule = UPLOAD_RULES[purpose];

  // Abort an in-flight upload when the control unmounts (e.g. the user switches type).
  useEffect(() => () => abortRef.current?.abort(), []);

  const upload = async (files: File[]) => {
    if (!files.length || disabled) return;
    setLocalError(null);
    const list = multiple ? files : files.slice(0, 1);
    for (const [i, file] of list.entries()) {
      const problem = checkUpload(purpose, file);
      if (problem) {
        setLocalError(`${file.name}: ${problem}`);
        continue;
      }
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setUploading({ name: file.name, progress: 0, index: i + 1, total: list.length });
      try {
        const result = await uploadFile(file, purpose, {
          signal: ctrl.signal,
          onProgress: (p) => setUploading((u) => (u ? { ...u, progress: p } : u)),
        });
        onUploaded(result, file);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') break;
        setLocalError(`${file.name}: ${errorMessage(err, 'Upload failed. Please try again.')}`);
      } finally {
        abortRef.current = null;
      }
    }
    setUploading(null);
  };

  const pick = () => inputRef.current?.click();

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled || uploading) return;
    void upload(Array.from(e.dataTransfer.files ?? []));
  };

  const shownError = localError ?? error ?? null;
  const hasFile = !!fileKey && !hidePreview;
  const describedBy = [`${base}-hint`, shownError ? `${base}-err` : ''].filter(Boolean).join(' ');

  return (
    <div className={cn('flex flex-col gap-1.5', className)} role="group" aria-labelledby={`${base}-label`}>
      <span id={`${base}-label`} className="text-sm font-semibold text-ink">
        {label}
      </span>
      <input
        ref={inputRef}
        type="file"
        accept={rule.accept}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = ''; // allow picking the same file again
          void upload(files);
        }}
      />

      {uploading ? (
        <div
          className="flex flex-col gap-2 rounded-card border border-line-2 bg-paper-2 px-4 py-3"
          aria-live="polite"
        >
          <div className="flex items-center gap-3">
            <Icon name={KIND_ICON[kind]} size={18} className="text-muted" />
            <span className="min-w-0 flex-1 truncate text-sm text-ink">
              Uploading {uploading.name}
              {uploading.total > 1 ? ` (${uploading.index} of ${uploading.total})` : ''}
            </span>
            <span className="tabular text-sm text-muted">{Math.round(uploading.progress * 100)} %</span>
            <Button variant="ghost" size="sm" onClick={() => abortRef.current?.abort()}>
              Cancel
            </Button>
          </div>
          <ProgressBar value={uploading.progress} label={`Uploading ${uploading.name}`} />
        </div>
      ) : hasFile ? (
        <div className="flex items-center gap-3 rounded-card border border-line-2 bg-surface p-2.5 pr-3">
          {kind === 'image' ? (
            <img
              src={fileUrl(fileKey!)}
              alt=""
              className="h-14 w-14 shrink-0 rounded-control border border-line bg-paper-2 object-cover"
            />
          ) : (
            <span className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-control bg-paper text-ink">
              <Icon name={KIND_ICON[kind]} size={24} />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-medium text-ink">{fileName || 'Uploaded file'}</span>
            <span className="block text-[13px] text-muted">Uploaded</span>
          </span>
          <Button variant="secondary" size="sm" onClick={pick} disabled={disabled}>
            Replace
          </Button>
          {onRemove && (
            <Button variant="ghost" size="sm" onClick={onRemove} disabled={disabled}>
              Remove
            </Button>
          )}
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <button
            type="button"
            onClick={pick}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={shownError ? true : undefined}
            className={cn(
              'flex min-h-[88px] w-full flex-col items-center justify-center gap-1 rounded-[12px] border-[1.5px] border-dashed px-4 py-3 text-center transition-colors',
              'disabled:cursor-not-allowed disabled:opacity-60',
              dragging ? 'border-accent bg-accent-soft' : 'border-line-2 bg-paper-2 hover:border-ink/40',
              shownError && 'border-danger',
            )}
          >
            <span className="flex items-center gap-2 text-[15px] font-medium text-ink">
              <Icon name="upload" size={18} />
              {buttonLabel ?? (multiple ? 'Upload files' : 'Upload a file')}
            </span>
            <span className="text-[13px] text-muted">or drag {multiple ? 'them' : 'it'} here</span>
          </button>
        </div>
      )}

      <p id={`${base}-hint`} className="text-[13px] leading-snug text-muted">
        {rule.label}
        {hint ? ` · ${hint}` : ''}
      </p>
      {shownError && (
        <p id={`${base}-err`} role="alert" className="flex items-start gap-1.5 text-[13px] leading-snug text-danger">
          <Icon name="alert" size={16} className="mt-px" />
          <span>{shownError}</span>
        </p>
      )}
    </div>
  );
}
