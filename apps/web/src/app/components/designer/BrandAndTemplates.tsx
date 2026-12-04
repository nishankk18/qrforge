/**
 * Brand kit (org.brandDesign: apply; admins can save the current design as the brand kit via PATCH /api/org)
 * and saved design templates (GET/POST/DELETE /api/templates).
 */
import { coerceDesign, type Design } from '@qrforge/shared';
import type { DesignTemplate, ListResponse, Me, OrgInfo } from '@qrforge/shared/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage, queryKeys } from '../../api/client';
import { UpgradeCard, useCan, useHasRole, useMe } from '../../shell';
import { Button, Dialog, Field, IconButton, Input, Skeleton, useConfirm, useToast } from '../../ui';
import { QrPreview } from '../preview/QrPreview';

/** Short link used for template thumbnails (keeps them light and identical in density). */
const THUMB_PAYLOAD = 'https://qr.example/abc1234';

export function BrandKitSection({ design, onApply }: { design: Design; onApply: (d: Design) => void }) {
  const { data: me } = useMe();
  const isAdmin = useHasRole('admin');
  const canTemplates = useCan('templates');
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const brandSource = me?.org.brandDesign ?? null;
  const brand = useMemo(() => (brandSource ? coerceDesign(brandSource) : null), [brandSource]);

  const save = useMutation({
    mutationFn: (brandDesign: Design | null) => api.patch<OrgInfo>('/org', { brandDesign }),
    onSuccess: (org, brandDesign) => {
      qc.setQueryData<Me>(queryKeys.me, (old) =>
        old ? { ...old, org: { ...old.org, brandDesign: org?.brandDesign ?? brandDesign } } : old,
      );
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      toast.success(brandDesign ? 'Brand kit saved' : 'Brand kit removed');
    },
    onError: (err) => toast.error('Could not save the brand kit', errorMessage(err)),
  });

  if (!me) return <Skeleton height={60} />;
  if (!canTemplates) return <UpgradeCard feature="templates" compact />;

  return (
    <div className="flex flex-col gap-3">
      {brand ? (
        <div className="flex items-center gap-3 rounded-card border border-line bg-paper-2 p-3">
          <QrPreview payload={THUMB_PAYLOAD} design={brand} size={56} label="Brand kit preview" />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-sm font-semibold text-ink">Your brand kit</p>
            <p className="m-0 text-[13px] text-muted">New codes start with this design.</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => onApply(brand)}>
            Apply
          </Button>
        </div>
      ) : (
        <p className="m-0 text-[13px] text-muted">
          {isAdmin
            ? 'Save a design as your brand kit and every new code starts with it.'
            : 'No brand kit yet. An admin can save one so every new code starts with it.'}
        </p>
      )}
      {isAdmin && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            leftIcon="palette"
            loading={save.isPending && save.variables !== null}
            onClick={async () => {
              if (
                brand &&
                !(await confirm({
                  title: 'Replace the brand kit?',
                  message: 'New codes will start with this design instead. Existing codes do not change.',
                  confirmLabel: 'Replace',
                }))
              )
                return;
              save.mutate(design);
            }}
          >
            {brand ? 'Replace brand kit with this design' : 'Save as brand kit'}
          </Button>
          {brand && (
            <Button
              variant="ghost"
              size="sm"
              loading={save.isPending && save.variables === null}
              onClick={async () => {
                if (
                  await confirm({
                    title: 'Remove the brand kit?',
                    message: 'New codes will start with the default design. Existing codes do not change.',
                    confirmLabel: 'Remove',
                    tone: 'danger',
                  })
                )
                  save.mutate(null);
              }}
            >
              Remove
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function TemplatesSection({ design, onApply }: { design: Design; onApply: (d: Design) => void }) {
  const canTemplates = useCan('templates');
  const canEdit = useHasRole('editor');
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const formId = `tpl${useId().replace(/:/g, '')}`;

  const list = useQuery({
    queryKey: queryKeys.templates,
    queryFn: () => api.get<ListResponse<DesignTemplate>>('/templates'),
    enabled: canTemplates,
    staleTime: 60_000,
  });

  const create = useMutation({
    mutationFn: (templateName: string) => api.post<DesignTemplate>('/templates', { name: templateName, design }),
    onSuccess: (t) => {
      void qc.invalidateQueries({ queryKey: queryKeys.templates });
      toast.success(`Saved "${t?.name ?? name.trim()}"`);
      setOpen(false);
      setName('');
    },
    onError: (err) => setNameError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/templates/${encodeURIComponent(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.templates }),
    onError: (err) => toast.error('Could not delete the template', errorMessage(err)),
  });

  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  // Parse stored designs once per list (keeps the memoised thumbnails from re-rendering).
  const designs = useMemo(() => new Map(items.map((t) => [t.id, coerceDesign(t.design)])), [items]);

  if (!canTemplates) return <UpgradeCard feature="templates" compact />;

  const submit = (e: FormEvent) => {
    // The dialog is portalled but React still bubbles submit to any form around the Designer (e.g. the wizard).
    e.stopPropagation();
    e.preventDefault();
    const n = name.trim();
    if (!n) {
      setNameError('Give the template a name');
      return;
    }
    if (n.length > 60) {
      setNameError('Keep it under 60 characters');
      return;
    }
    setNameError(null);
    create.mutate(n);
  };

  return (
    <div className="flex flex-col gap-3">
      {list.isLoading ? (
        <Skeleton height={72} />
      ) : list.isError ? (
        <p className="m-0 text-[13px] text-danger">Could not load templates. {errorMessage(list.error)}</p>
      ) : items.length === 0 ? (
        <p className="m-0 text-[13px] text-muted">No saved templates yet. Save a design to reuse it on other codes.</p>
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
          {items.map((t) => (
            <li key={t.id} className="flex items-center gap-2 rounded-card border border-line bg-surface p-2">
              <button
                type="button"
                onClick={() => onApply(designs.get(t.id) ?? coerceDesign(t.design))}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-control text-left hover:bg-paper-2"
                aria-label={`Apply template ${t.name}`}
              >
                <QrPreview payload={THUMB_PAYLOAD} design={designs.get(t.id) ?? coerceDesign(t.design)} size={44} label="" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{t.name}</span>
              </button>
              {canEdit && (
                <IconButton
                  label={`Delete template ${t.name}`}
                  icon="trash"
                  size="sm"
                  variant="danger"
                  loading={remove.isPending && remove.variables === t.id}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `Delete "${t.name}"?`,
                        message: 'Codes that used it keep their design.',
                        confirmLabel: 'Delete',
                        tone: 'danger',
                      })
                    )
                      remove.mutate(t.id);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <Button variant="secondary" size="sm" leftIcon="plus" className="self-start" onClick={() => setOpen(true)}>
          Save this design as a template
        </Button>
      )}

      <Dialog
        open={open}
        onClose={() => !create.isPending && setOpen(false)}
        title="Save as template"
        description="Reuse this design on other codes in your workspace."
        size="sm"
        dismissible={!create.isPending}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={create.isPending}>
              Cancel
            </Button>
            <Button type="submit" form={formId} loading={create.isPending}>
              Save template
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} noValidate>
          <Field label="Template name" error={nameError} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Green with logo" />
          </Field>
        </form>
      </Dialog>
    </div>
  );
}
