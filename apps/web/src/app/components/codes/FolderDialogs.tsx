/**
 * Folder dialogs: create / rename a folder, and move one or more codes to a folder.
 */
import { FolderInputSchema, type Folder } from '@qrforge/shared/api';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { errorMessage, fieldErrors } from '../../api/client';
import { Button, Dialog, Field, Input, Select, useToast } from '../../ui';
import { isPlanError, useCodeActions, useFolders, type CodeRef } from './hooks';
import { pluralCodes } from './codeList';

export function FolderNameDialog({
  open,
  onClose,
  folder,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  /** Rename this folder; omit to create a new one. */
  folder?: Folder | null;
  onSaved?: (folder: Folder) => void;
}) {
  const actions = useCodeActions();
  const toast = useToast();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const formId = `folder-form${useId().replace(/:/g, '')}`;

  useEffect(() => {
    if (open) {
      setName(folder?.name ?? '');
      setError(null);
    }
  }, [open, folder]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = FolderInputSchema.safeParse({ name });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a folder name');
      return;
    }
    setBusy(true);
    try {
      const saved = folder
        ? await actions.renameFolder(folder.id, parsed.data)
        : await actions.createFolder(parsed.data);
      toast.success(folder ? 'Folder renamed' : `Folder “${saved.name}” created`);
      onSaved?.(saved);
      onClose();
    } catch (err) {
      if (isPlanError(err)) onClose();
      else setError(fieldErrors(err).name ?? errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={folder ? 'Rename folder' : 'New folder'}
      size="sm"
      dismissible={!busy}
      initialFocus={inputRef}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy}>
            {folder ? 'Save' : 'Create folder'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <Field label="Folder name" error={error} required>
          <Input
            ref={inputRef}
            value={name}
            maxLength={60}
            autoComplete="off"
            placeholder="e.g. Restaurant"
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError(null);
            }}
          />
        </Field>
      </form>
    </Dialog>
  );
}

const NEW_FOLDER = '__new__';
const NO_FOLDER = '__none__';

/** Moves codes to an existing folder, a new folder or out of any folder. */
export function MoveToFolderDialog({
  open,
  onClose,
  codes,
  currentFolderId,
  onMoved,
}: {
  open: boolean;
  onClose: () => void;
  codes: CodeRef[];
  /** Pre-selects the code's current folder (single code). */
  currentFolderId?: string | null;
  onMoved?: (ids: string[]) => void;
}) {
  const folders = useFolders(open);
  const actions = useCodeActions();
  const [target, setTarget] = useState<string>(NO_FOLDER);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const formId = `move-form${useId().replace(/:/g, '')}`;

  useEffect(() => {
    if (open) {
      setTarget(currentFolderId ?? NO_FOLDER);
      setNewName('');
      setError(null);
    }
  }, [open, currentFolderId]);

  const items = folders.data?.items ?? [];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let folderId: string | null = null;
      let folderName: string | undefined;
      if (target === NEW_FOLDER) {
        const parsed = FolderInputSchema.safeParse({ name: newName });
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? 'Enter a folder name');
          return;
        }
        const created = await actions.createFolder(parsed.data);
        folderId = created.id;
        folderName = created.name;
      } else if (target !== NO_FOLDER) {
        folderId = target;
        folderName = items.find((f) => f.id === target)?.name;
      }
      const moved = await actions.move(codes, folderId, folderName);
      onMoved?.(moved);
      onClose();
    } catch (err) {
      if (isPlanError(err)) onClose();
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={codes.length === 1 ? `Move “${codes[0].name}”` : `Move ${pluralCodes(codes.length)}`}
      size="sm"
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy} disabled={folders.isPending}>
            Move
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field
          label="Folder"
          error={target !== NEW_FOLDER ? error : null}
          hint={folders.isError ? 'Could not load your folders. You can still create a new one.' : undefined}
        >
          <Select value={target} onChange={(e) => setTarget(e.target.value)} disabled={folders.isPending}>
            <option value={NO_FOLDER}>No folder</option>
            {items.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
            <option value={NEW_FOLDER}>New folder…</option>
          </Select>
        </Field>
        {target === NEW_FOLDER && (
          <Field label="New folder name" error={error} required>
            <Input
              value={newName}
              maxLength={60}
              autoFocus
              autoComplete="off"
              onChange={(e) => {
                setNewName(e.target.value);
                if (error) setError(null);
              }}
            />
          </Field>
        )}
      </form>
    </Dialog>
  );
}
