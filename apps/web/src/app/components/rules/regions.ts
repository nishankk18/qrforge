/**
 * Country, language and time-zone option lists for the rules editor.
 * Display names come from Intl.DisplayNames (browser locale data), so no big translation tables ship with the app.
 */

/** ISO 3166-1 alpha-2 codes (plus XK, which Cloudflare reports for Kosovo). */
export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO ' +
  'FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE ' +
  'JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO ' +
  'MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW ' +
  'PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM ' +
  'TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' ');

/** Widely used ISO 639-1 language codes (primary subtags, as matched against Accept-Language). */
export const LANGUAGE_CODES: readonly string[] = (
  'af am ar az be bg bn bs ca cs cy da de el en es et eu fa fi fil fr ga gl gu he hi hr hu hy id is it ja ka kk km ' +
  'kn ko ky lo lt lv mk ml mn mr ms mt my nb ne nl no pa pl ps pt ro ru si sk sl sq sr sv sw ta te th tl tr uk ur uz ' +
  'vi xh yo zh zu'
).split(' ');

export interface NamedOption {
  code: string;
  name: string;
}

function displayNames(type: 'region' | 'language', locale?: string): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames(locale ? [locale] : undefined, { type });
  } catch {
    return null;
  }
}

function named(codes: readonly string[], type: 'region' | 'language', locale?: string): NamedOption[] {
  const dn = displayNames(type, locale);
  return codes
    .map((code) => {
      let name = code;
      try {
        name = dn?.of(type === 'region' ? code : code.toLowerCase()) ?? code;
      } catch {
        /* unknown code in this runtime */
      }
      return { code, name };
    })
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}

let countryCache: NamedOption[] | null = null;
let languageCache: NamedOption[] | null = null;

/** Countries sorted by localized name. */
export function countryOptions(): NamedOption[] {
  countryCache ??= named(COUNTRY_CODES, 'region');
  return countryCache;
}

/** Languages sorted by localized name. */
export function languageOptions(): NamedOption[] {
  languageCache ??= named(LANGUAGE_CODES, 'language');
  return languageCache;
}

/** Human name for a country or language code. */
export function optionName(code: string, type: 'region' | 'language'): string {
  const list = type === 'region' ? countryOptions() : languageOptions();
  return list.find((o) => o.code === code)?.name ?? code;
}

const FALLBACK_ZONES = [
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Warsaw',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

/** Every IANA time zone the browser knows (always includes `ensure`). */
export function timeZoneOptions(ensure?: string): string[] {
  let zones: string[] = FALLBACK_ZONES;
  try {
    const supported = (
      Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    ).supportedValuesOf?.('timeZone');
    if (supported && supported.length) zones = supported.includes('UTC') ? supported : ['UTC', ...supported];
  } catch {
    /* old browser */
  }
  return ensure && !zones.includes(ensure) ? [ensure, ...zones] : zones;
}

/** Day order shown in the editor (Monday first); values are 0 = Sunday … 6 = Saturday. */
export const WEEK_DAYS: { value: number; short: string; long: string }[] = [
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
  { value: 0, short: 'Sun', long: 'Sunday' },
];
