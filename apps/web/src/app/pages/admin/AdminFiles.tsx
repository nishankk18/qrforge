/**
 * Admin file takedown: take one uploaded file offline (or put it back) by its /f/ link or key, e.g. a PDF reported
 * as phishing that circulates by direct link. The API moves it to a non-public prefix and purges the edge caches
 * (`POST /admin/files/quarantine` / `restore`). Blocking a code already does this for the files only that code uses.
 */
import { AdminFileInputSchema, issuesToFields, type AdminFileResponse } from '@qrforge/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '../../api/client';
import { Button, Card, CardHeader, Field, Input, useConfirm, useToast } from '../../ui';

type FileAction = 'quarantine' | 'restore';

export function AdminFiles() {
  const toast = useToast();
  const confirm = useConfirm();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ action: FileAction; res: AdminFileResponse } | null>(null);

  const run = useMutation({
    mutationFn: ({ action, key }: { action: FileAction; key: string }) =>
      api.post<AdminFileResponse>(`/admin/files/${action}`, { key }),
    onSuccess: (res, { action }) => {
      setResult({ action, res });
      if (!res.moved) toast.info('Nothing changed', 'The file was already in that state, or does not exist.');
      else toast.success(action === 'quarantine' ? 'File taken offline' : 'File is back online');
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = async (action: FileAction) => {
    const parsed = AdminFileInputSchema.safeParse({ key: value });
    if (!parsed.success) {
      setError(issuesToFields(parsed.error.issues).key ?? 'Paste a file link or key');
      return;
    }
    setError(null);
    setResult(null);
    if (action === 'quarantine') {
      const ok = await confirm({
        title: 'Take this file offline?',
        message: 'Its link stops working everywhere, including on landing pages that show it.',
        confirmLabel: 'Take offline',
        tone: 'danger',
      });
      if (!ok) return;
    }
    run.mutate({ action, key: parsed.data.key });
  };

  return (
    <Card as="section" aria-labelledby="admin-files-title">
      <CardHeader
        title={<span id="admin-files-title">Take down a file</span>}
        description="Paste the link of an uploaded file (…/f/o/…) or its key. Blocking a code already takes down the files only that code uses."
      />
      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-start"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit('quarantine');
        }}
      >
        <Field label="File link or key" error={error}>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="https://api.example/f/o/…/file.pdf"
            autoCapitalize="none"
            spellCheck={false}
          />
        </Field>
        <Button
          type="submit"
          variant="danger"
          className="sm:mt-[26px]"
          loading={run.isPending && run.variables?.action === 'quarantine'}
        >
          Take offline
        </Button>
        <Button
          type="button"
          variant="secondary"
          className="sm:mt-[26px]"
          loading={run.isPending && run.variables?.action === 'restore'}
          onClick={() => void submit('restore')}
        >
          Put back online
        </Button>
      </form>
      {result && (
        <p role="status" className="mt-3 text-sm text-body">
          <span className="break-all font-mono text-[13px] text-ink">{result.res.key}</span>{' '}
          {result.res.moved
            ? result.action === 'quarantine'
              ? 'is offline.'
              : 'is online again.'
            : 'was not changed (already in that state, or no such file).'}
        </p>
      )}
    </Card>
  );
}
