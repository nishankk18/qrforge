/**
 * Content fields for one QR type (all 20 types), fully controlled.
 *
 *   const [content, setContent] = useState(() => emptyContent('menu'));
 *   const check = validateContent('menu', content);          // { ok, content } | { ok: false, errors }
 *   <ContentForm type="menu" mode="dynamic" value={content} onChange={setContent} errors={errors} />
 *
 * Validation uses the shared zod schemas (packages/shared qr-types) so the form and the API agree exactly.
 * Errors are keyed by dotted path ("links.0.url"); every input carries `data-path` so pages can focus the first
 * invalid field.
 */
import { isHostedType, type QrMode, type QrTypeId } from '@qrforge/shared';
import { useCallback, useMemo, useRef, type ReactNode } from 'react';
import { cn } from '../../ui';
import { ThemeColorField, type FormCtx } from './fields';
import {
  EmailForm,
  LocationForm,
  PhoneForm,
  SmsForm,
  TextForm,
  UrlForm,
  WhatsAppForm,
  WifiForm,
} from './forms/basic';
import { ImagesForm, Mp3Form, PdfForm, VideoForm } from './forms/media';
import { MenuForm } from './forms/menu';
import { AppStoreForm, CouponForm, EventForm, FeedbackForm, LinksForm, SocialForm } from './forms/pages';
import { VCardForm } from './forms/vcard';
import { setIn, type ContentValue } from './model';

export { emptyContent, validateContent } from './model';

export interface ContentFormProps {
  type: QrTypeId;
  mode: QrMode;
  /** Current content value (shape = contentSchemas[type] input). */
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  /** Field errors keyed by dotted path, e.g. "links.0.url". */
  errors?: Record<string, string>;
  disabled?: boolean;
  className?: string;
}

const FORMS: Record<QrTypeId, (props: { ctx: FormCtx }) => ReactNode> = {
  url: UrlForm,
  vcard: VCardForm,
  pdf: PdfForm,
  menu: MenuForm,
  links: LinksForm,
  wifi: WifiForm,
  social: SocialForm,
  appstore: AppStoreForm,
  images: ImagesForm,
  video: VideoForm,
  mp3: Mp3Form,
  coupon: CouponForm,
  event: EventForm,
  feedback: FeedbackForm,
  email: EmailForm,
  sms: SmsForm,
  phone: PhoneForm,
  text: TextForm,
  location: LocationForm,
  whatsapp: WhatsAppForm,
};

const NO_ERRORS: Record<string, string> = {};

export function ContentForm({ type, mode, value, onChange, errors, disabled, className }: ContentFormProps) {
  // Latest value, updated synchronously on every change so that several updates in one tick (or an upload that
  // finishes after the user typed) all build on each other instead of on a stale render.
  const latest = useRef<ContentValue>(value);
  latest.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const commit = useCallback((next: ContentValue) => {
    latest.current = next;
    onChangeRef.current(next);
  }, []);

  const ctx = useMemo<FormCtx>(
    () => ({
      type,
      mode,
      value,
      errors: errors ?? NO_ERRORS,
      disabled,
      set: (path, v) => commit(setIn(latest.current, path, v)),
      replace: (next) => commit(typeof next === 'function' ? next(latest.current) : next),
    }),
    [type, mode, value, errors, disabled, commit],
  );

  const Form = FORMS[type];
  // Static vCard / event / text codes have no landing page, so the page colour only applies to dynamic codes.
  const showTheme = mode === 'dynamic' && isHostedType(type);

  return (
    <div className={cn('flex flex-col gap-6', className)}>
      <Form ctx={ctx} />
      {showTheme && <ThemeColorField ctx={ctx} />}
      {errors?._form && (
        <p role="alert" className="text-[13px] text-danger">
          {errors._form}
        </p>
      )}
    </div>
  );
}

/**
 * Focuses the first invalid control inside `root` (inputs carry aria-invalid via <Field>; uploads mark their
 * button). Returns true when something was focused.
 */
export function focusFirstInvalid(root: HTMLElement | null): boolean {
  const el = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!el) return false;
  el.focus({ preventScroll: false });
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return true;
}
