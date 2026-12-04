/**
 * UTM parameters and tracking pixels for dynamic codes (feature `utmPixels`).
 */
import * as z from 'zod';

const utmValue = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => (v ? v : undefined));

export const UtmSchema = z.object({
  source: utmValue,
  medium: utmValue,
  campaign: utmValue,
  term: utmValue,
  content: utmValue,
});
/** All keys optional (the schema output marks them required-but-undefined, which is awkward for callers). */
export type Utm = Partial<z.infer<typeof UtmSchema>>;

export const PixelsSchema = z.object({
  /** Meta (Facebook) pixel id, digits only. */
  metaPixelId: z
    .string()
    .trim()
    .regex(/^\d{5,20}$/, 'Meta pixel ids are 5–20 digits')
    .optional(),
  /** Google tag id: G-XXXX (GA4), AW-XXXX (Ads), GT-XXXX, DC-XXXX. */
  googleTagId: z
    .string()
    .trim()
    .regex(/^(G|AW|GT|DC)-[A-Z0-9]{4,20}$/, 'Use a Google tag id like G-ABC123XYZ')
    .optional(),
});
export type Pixels = z.infer<typeof PixelsSchema>;

/** True when any UTM field is filled. */
export function hasUtm(utm: Utm | null | undefined): boolean {
  return !!utm && Object.values(utm).some((v) => !!v);
}

/** True when any pixel is configured. */
export function hasPixels(pixels: Pixels | null | undefined): boolean {
  return !!pixels && (!!pixels.metaPixelId || !!pixels.googleTagId);
}
