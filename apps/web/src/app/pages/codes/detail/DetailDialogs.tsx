/**
 * "Duplicate as new code" for static codes: edit the content and create a fresh static code (a static code's content
 * lives in the printed pattern, so changing it always means a new code). The old code keeps working as printed.
 *
 * Static codes of link types (made before those became dynamic-only) get "Make a dynamic copy" instead: the new code
 * is dynamic, because a static one of that type can't be created any more.
 */
import { QR_TYPES, type Design } from '@qrforge/shared';
import { CODE_NAME_MAX, type Code } from '@qrforge/shared/api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, errorMessage, fieldErrors, isApiError, queryKeys } from '../../../api/client';
import { ContentForm, validateContent } from '../../../components/content/ContentForm';
import { fieldsUnder } from '../../../components/codes/values';
import { isLegacyStatic } from '../../../lib/codeModes';
import { paths } from '../../../router';
import { Banner, Button, Dialog, Field, Input, useToast } from '../../../ui';

export function NewFromStaticDialog({
  open,
  onClose,
  code,
  design,
}: {
  open: boolean;
  onClose: () => void;
  code: Code;
  /** Design to use for the new code (current draft). */
  design: Design;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [content, setContent] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const formId = `dup${useId().replace(/:/g, '')}`;
  // Link types are dynamic-only now: their copy becomes a dynamic code (with a short link it can change later).
  const mode = isLegacyStatic(code) ? 'dynamic' : 'static';

  useEffect(() => {
    if (open) {
      setName(`${code.name} (new)`.slice(0, CODE_NAME_MAX));
      setContent(structuredClone(code.content as unknown as Record<string, unknown>));
      setErrors({});
      setNameError(null);
      setFormError(null);
    }
  }, [open, code]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setNameError('Give your code a name');
      return;
    }
    const v = validateContent(code.type, content);
    if (!v.ok) {
      setErrors(v.errors);
      return;
    }
    setBusy(true);
    try {
      const created = await api.post<Code>('/codes', {
        name: name.trim(),
        type: code.type,
        mode,
        content: v.content,
        design,
        folderId: code.folderId,
        tags: code.tags,
      });
      void qc.invalidateQueries({ queryKey: queryKeys.codes() });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void qc.invalidateQueries({ queryKey: queryKeys.folders });
      toast.success('New code created', 'Download it and print it in place of the old one.');
      onClose();
      navigate(paths.code(created.id));
    } catch (err) {
      if (isApiError(err) && err.isPlanError) {
        onClose();
        return;
      }
      const f = fieldErrors(err);
      setErrors(fieldsUnder(f, 'content'));
      if (f.name) setNameError(f.name);
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={mode === 'dynamic' ? 'Make a dynamic copy' : 'Duplicate as new code'}
      description={
        mode === 'dynamic'
          ? `New ${QR_TYPES[code.type].label} codes are always dynamic, so you can change them after printing. Check the content below; the old code keeps working as printed.`
          : "Change the content below. We'll create a new static code; the old one keeps working as printed."
      }
      size="lg"
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy}>
            {mode === 'dynamic' ? 'Create dynamic code' : 'Create new code'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-5">
        {formError && <Banner tone="danger">{formError}</Banner>}
        <Field label="Name" error={nameError} required>
          <Input
            value={name}
            maxLength={CODE_NAME_MAX}
            onChange={(e) => {
              setName(e.target.value);
              if (nameError) setNameError(null);
            }}
          />
        </Field>
        <ContentForm
          type={code.type}
          mode={mode}
          value={content}
          errors={errors}
          disabled={busy}
          onChange={(next) => {
            setContent(next);
            if (Object.keys(errors).length) setErrors({});
          }}
        />
      </form>
    </Dialog>
  );
}
