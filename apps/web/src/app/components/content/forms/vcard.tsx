/**
 * vCard form: name, work details, repeatable phones and emails, website, address, note and (dynamic only) a photo.
 */
import { Button, Field, Input, Select } from '../../../ui';
import { FileUpload } from '../FileUpload';
import { arr, FormSection, Row, RowToolbar, str, TextAreaField, TextField, type FormCtx } from '../fields';
import { moveItem, removeItem } from '../model';
import { autoPrefixUrl } from './basic';

const PHONE_LABELS = ['Mobile', 'Work', 'Home', 'Fax', 'Other'];
const EMAIL_LABELS = ['Work', 'Home', 'Other'];
const MAX_ROWS = 5;

function LabelSelect({
  ctx,
  path,
  options,
  label,
}: {
  ctx: FormCtx;
  path: string;
  options: string[];
  label: string;
}) {
  const value = str(ctx.value, path);
  const opts = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <Field label={label} labelHidden className="w-[7.5rem] shrink-0">
      <Select
        value={value || options[0]}
        disabled={ctx.disabled}
        onChange={(e) => ctx.set(path, e.target.value)}
        options={opts.map((o) => ({ value: o, label: o }))}
      />
    </Field>
  );
}

export function VCardForm({ ctx }: { ctx: FormCtx }) {
  const phones = arr(ctx.value, 'phones');
  const emails = arr(ctx.value, 'emails');
  const dynamic = ctx.mode === 'dynamic';

  return (
    <>
      <FormSection title="Name">
        <Row>
          <TextField ctx={ctx} path="firstName" label="First name" required maxLength={100} autoComplete="given-name" />
          <TextField ctx={ctx} path="lastName" label="Last name" maxLength={100} autoComplete="family-name" />
        </Row>
        <Row>
          <TextField ctx={ctx} path="org" label="Company" maxLength={120} autoComplete="organization" />
          <TextField ctx={ctx} path="title" label="Job title" maxLength={120} autoComplete="organization-title" />
        </Row>
        {dynamic && (
          <FileUpload
            purpose="avatar"
            kind="image"
            label="Photo (optional)"
            fileKey={str(ctx.value, 'photoKey') || null}
            fileName="Profile photo"
            buttonLabel="Upload a photo"
            disabled={ctx.disabled}
            error={ctx.errors.photoKey}
            onUploaded={(res) => ctx.set('photoKey', res.key)}
            onRemove={() => ctx.set('photoKey', undefined)}
          />
        )}
      </FormSection>

      <FormSection
        title="Phone numbers"
        aside={<span className="text-[13px] text-muted">Up to {MAX_ROWS}</span>}
      >
        {phones.map((_, i) => (
          <div key={i} className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
            <LabelSelect ctx={ctx} path={`phones.${i}.label`} options={PHONE_LABELS} label={`Type of phone ${i + 1}`} />
            <Field
              label={`Phone ${i + 1}`}
              labelHidden
              error={ctx.errors[`phones.${i}.number`]}
              className="order-last min-w-0 basis-full sm:order-none sm:basis-auto sm:flex-1"
            >
              <Input
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="+1 555 010 0200"
                maxLength={32}
                value={str(ctx.value, `phones.${i}.number`)}
                disabled={ctx.disabled}
                data-path={`phones.${i}.number`}
                onChange={(e) => ctx.set(`phones.${i}.number`, e.target.value)}
              />
            </Field>
            <RowToolbar
              className="ml-auto sm:ml-0"
              group="phones"
              index={i}
              count={phones.length}
              itemLabel={`phone ${i + 1}`}
              disabled={ctx.disabled}
              onMove={(from, to) => ctx.set('phones', moveItem(phones, from, to))}
              onRemove={(idx) => ctx.set('phones', removeItem(phones, idx))}
            />
          </div>
        ))}
        {phones.length < MAX_ROWS && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon="plus"
            className="self-start"
            disabled={ctx.disabled}
            onClick={() =>
              ctx.set('phones', [...phones, { label: phones.length ? 'Work' : 'Mobile', number: '' }])
            }
          >
            Add phone
          </Button>
        )}
      </FormSection>

      <FormSection title="Email addresses" aside={<span className="text-[13px] text-muted">Up to {MAX_ROWS}</span>}>
        {emails.map((_, i) => (
          <div key={i} className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
            <LabelSelect ctx={ctx} path={`emails.${i}.label`} options={EMAIL_LABELS} label={`Type of email ${i + 1}`} />
            <Field
              label={`Email ${i + 1}`}
              labelHidden
              error={ctx.errors[`emails.${i}.email`]}
              className="order-last min-w-0 basis-full sm:order-none sm:basis-auto sm:flex-1"
            >
              <Input
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="ann@example.com"
                maxLength={254}
                value={str(ctx.value, `emails.${i}.email`)}
                disabled={ctx.disabled}
                data-path={`emails.${i}.email`}
                onChange={(e) => ctx.set(`emails.${i}.email`, e.target.value)}
              />
            </Field>
            <RowToolbar
              className="ml-auto sm:ml-0"
              group="emails"
              index={i}
              count={emails.length}
              itemLabel={`email ${i + 1}`}
              disabled={ctx.disabled}
              onMove={(from, to) => ctx.set('emails', moveItem(emails, from, to))}
              onRemove={(idx) => ctx.set('emails', removeItem(emails, idx))}
            />
          </div>
        ))}
        {emails.length < MAX_ROWS && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon="plus"
            className="self-start"
            disabled={ctx.disabled}
            onClick={() => ctx.set('emails', [...emails, { label: emails.length ? 'Home' : 'Work', email: '' }])}
          >
            Add email
          </Button>
        )}
      </FormSection>

      <FormSection title="Website and address">
        <TextField
          ctx={ctx}
          path="website"
          label="Website"
          type="url"
          inputMode="url"
          placeholder="https://example.com"
          maxLength={2048}
          onBlurValue={autoPrefixUrl}
        />
        <TextField ctx={ctx} path="address.street" label="Street" maxLength={200} autoComplete="street-address" />
        <Row>
          <TextField ctx={ctx} path="address.city" label="City" maxLength={100} autoComplete="address-level2" />
          <TextField ctx={ctx} path="address.region" label="State or region" maxLength={100} autoComplete="address-level1" />
        </Row>
        <Row>
          <TextField ctx={ctx} path="address.postcode" label="Postcode" maxLength={20} autoComplete="postal-code" />
          <TextField ctx={ctx} path="address.country" label="Country" maxLength={100} autoComplete="country-name" />
        </Row>
      </FormSection>

      <TextAreaField
        ctx={ctx}
        path="note"
        label="Note"
        maxLength={500}
        counter
        rows={3}
        hint={ctx.mode === 'static' ? 'Everything is stored inside the code, so shorter is easier to scan.' : undefined}
      />
    </>
  );
}
