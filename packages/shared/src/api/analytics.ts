/**
 * Analytics (owner: W-BILLING). Viewer+.
 *
 * - GET /analytics?codeId&from&to            → AnalyticsResponse
 *   from/to are UTC days 'YYYY-MM-DD' (inclusive); default = last 30 days.
 *   Basic plan (`features.analytics === 'basic'`): range clamped to the last 30 days, only total/series/countries/devices
 *   are filled (other arrays empty, `limited: true`).
 * - GET /analytics/export.csv?codeId&from&to&cursor → text/csv of raw scans, columns ANALYTICS_CSV_COLUMNS
 *   (csvExport feature). One request returns at most a few thousand rows (Workers CPU budget); when more remain the
 *   response carries `X-Next-Cursor: <cursor>` — request the same URL with `&cursor=<cursor>` and append the next
 *   part (rows only: no BOM, no header line) until no X-Next-Cursor comes back.
 */
import * as z from 'zod';
import { queryString } from './common';

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .optional();

export const AnalyticsQuerySchema = z.object({
  codeId: queryString(64),
  from: day,
  to: day,
  /** CSV export only: continue after this row ("<ts>:<id>", from the previous part's X-Next-Cursor header). */
  cursor: z
    .string()
    .regex(/^\d{1,16}:\d{1,16}$/, 'Invalid cursor')
    .optional(),
});

/** Response header of a CSV export part when more rows remain (value = the next `cursor`). */
export const ANALYTICS_EXPORT_NEXT_HEADER = 'X-Next-Cursor';
export type AnalyticsQuery = z.input<typeof AnalyticsQuerySchema>;

export const DEFAULT_ANALYTICS_DAYS = 30;
export const MAX_ANALYTICS_DAYS = 366;

export interface CountItem {
  key: string;
  count: number;
}

export interface SeriesPoint {
  day: string;
  total: number;
  unique: number;
}

export interface AnalyticsResponse {
  /** Effective (possibly clamped) range. */
  from: string;
  to: string;
  total: number;
  unique: number;
  /** One point per day in range (zero-filled). */
  series: SeriesPoint[];
  /** key = ISO-2 country code ('XX' unknown). */
  countries: CountItem[];
  /** key = "City, CC". */
  cities: CountItem[];
  /** key = mobile|tablet|desktop|other. */
  devices: CountItem[];
  os: CountItem[];
  browsers: CountItem[];
  languages: CountItem[];
  /** 24 buckets, UTC hour. */
  hours: number[];
  /** 7 buckets, 0 = Sunday (UTC). */
  weekdays: number[];
  topCodes: { id: string; name: string; count: number }[];
  /** true on the basic analytics plan. */
  limited: boolean;
}

export const ANALYTICS_CSV_COLUMNS = [
  'timestamp',
  'code_id',
  'code_name',
  'code_slug',
  'country',
  'region',
  'city',
  'device',
  'os',
  'browser',
  'language',
  'unique',
  'variant',
] as const;
