/**
 * Page title that can be renamed in place: the h1 plus an edit button; editing shows an input with Save / Cancel.
 * Enter saves, Esc cancels. Validation matches the API (1–120 characters).
 */
import { CODE_NAME_MAX } from '@qrforge/shared/api';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, IconButton, Input, usePageTitle } from '../../ui';

export function InlineRename({
  value,
  onSave,
  canEdit,
}: {
  value: string;
  /** Resolves when saved; throw to keep the editor open (the caller shows the error). */
  onSave: (name: string) => Promise<void>;
  canEdit: boolean;
}) {
  usePageTitle(value);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const cancel = () => {
    setEditing(false);
    setError(null);
    setDraft(value);
    requestAnimationFrame(() => editButtonRef.current?.focus());
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = draft.trim();
    if (!name) {
      setError('Give your code a name');
      return;
    }
    if (name === value) {
      cancel();
      return;
    }
    setBusy(true);
    try {
      await onSave(name);
      setEditing(false);
      setError(null);
      requestAnimationFrame(() => editButtonRef.current?.focus());
    } catch {
      /* caller reported the error; keep editing */
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <div className="flex min-w-0 items-center gap-1">
        <h1 className="min-w-0 break-words font-display text-[26px] font-bold leading-tight text-ink sm:text-[32px]">
          {value}
        </h1>
        {canEdit && (
          <IconButton
            ref={editButtonRef}
            label="Rename code"
            icon="edit"
            size="sm"
            onClick={() => setEditing(true)}
          />
        )}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-1.5" noValidate>
      <label htmlFor="code-name" className="sr-only">
        Code name
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[12rem] flex-1">
          <Input
            ref={inputRef}
            id="code-name"
            value={draft}
            maxLength={CODE_NAME_MAX}
            invalid={!!error}
            aria-describedby={error ? 'code-name-error' : undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
            className="font-display font-bold"
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" loading={busy}>
            Save
          </Button>
          <Button variant="secondary" onClick={cancel} disabled={busy}>
            Cancel
          </Button>
        </div>
      </div>
      {error && (
        <p id="code-name-error" className="text-[13px] text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
