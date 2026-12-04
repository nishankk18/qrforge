/**
 * Static vs dynamic in plain words (product rule of 2026-09-27).
 *
 * Every code that opens a link (url, email, sms, phone, location, whatsapp) is dynamic-only: it goes through our short
 * link, so it can be changed later, counts scans and stops when the workspace's plan ends. Static stays only where the
 * data belongs inside the pattern: WiFi (always static) and, as a choice, vCard, event and text. Scanning a static
 * code never touches our servers, so nobody (not us, not the workspace) can switch it off. (Its content is still
 * saved with the code in the workspace, so it can be downloaded again and is part of the data export.)
 *
 * Static rows of link types created before the rule keep working exactly as printed; they just can't be created or
 * copied as static any more ("legacy static").
 *
 * Everything here reads QR_TYPES, so the copy follows the shared type table. Pure; tested in apps/web/test.
 */
import { QR_TYPES, STATIC_TYPE_IDS, isLegacyStaticType, type QrMode, type QrTypeId } from '@qrforge/shared';

/** "a", "a and b", "a, b and c". */
export function andList(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** How each type is named inside a sentence ("static WiFi, vCard, event and text codes"). */
const TYPE_WORDS: Partial<Record<QrTypeId, string>> = {
  wifi: 'WiFi',
  vcard: 'vCard',
  event: 'event',
  text: 'text',
};

/** Reading order for the list (WiFi first: the one that is always static). */
const WORD_ORDER: readonly QrTypeId[] = ['wifi', 'vcard', 'event', 'text'];

function typeWords(ids: readonly QrTypeId[]): string {
  const rank = (t: QrTypeId) => {
    const i = WORD_ORDER.indexOf(t);
    return i < 0 ? WORD_ORDER.length : i;
  };
  return andList([...ids].sort((a, b) => rank(a) - rank(b)).map((t) => TYPE_WORDS[t] ?? QR_TYPES[t].label));
}

/** The types that can be static, for sentences: "WiFi, vCard, event and text". */
export function staticTypesPhrase(): string {
  return typeWords(STATIC_TYPE_IDS);
}

/** Types where people choose between static and dynamic ("vCard, event and text"). */
export function choiceTypeIds(): QrTypeId[] {
  return STATIC_TYPE_IDS.filter((t) => QR_TYPES[t].modes.length > 1);
}

/** "vCard, event and text". */
export function choiceTypesPhrase(): string {
  return typeWords(choiceTypeIds());
}

/** "Static codes are only available for WiFi, vCard, event and text codes." */
export function staticOnlyForSentence(): string {
  return `Static codes are only available for ${staticTypesPhrase()} codes.`;
}

/** The only mode a type allows, or null when people can choose. */
export function onlyModeOf(type: QrTypeId): QrMode | null {
  const modes = QR_TYPES[type].modes;
  return modes.length === 1 ? modes[0] : null;
}

/**
 * A static code of a type that can't be static any more (a link type made before 2026-09-27, shared
 * LEGACY_STATIC_TYPE_IDS). It keeps working as printed, but it can't be copied as static: a new version has to be
 * dynamic.
 */
export function isLegacyStatic(code: { type: QrTypeId; mode: QrMode }): boolean {
  return code.mode === 'static' && isLegacyStaticType(code.type);
}

// ───────────────────────── deleting codes: honest copy ─────────────────────────

/** What is known about the codes an action touches (mode missing = treat as dynamic). */
export interface ModeMix {
  dynamic: number;
  static: number;
}

export function modeMix(codes: readonly { mode?: QrMode }[]): ModeMix {
  let dynamic = 0;
  let stat = 0;
  for (const c of codes) {
    if (c.mode === 'static') stat++;
    else dynamic++;
  }
  return { dynamic, static: stat };
}

/** Toast after moving codes to the trash. Static codes keep working when printed: their data is in the pattern. */
export function trashedDescription(mix: ModeMix, retentionDays: number): string {
  const restore = `You can restore them for ${retentionDays} days.`;
  if (mix.static === 0) return `Codes in the trash stop working. ${restore}`;
  if (mix.dynamic === 0) {
    return `Printed static codes keep working, because their data is inside the pattern. ${restore}`;
  }
  return `Dynamic codes in the trash stop working. Printed static codes keep working, because their data is inside the pattern. ${restore}`;
}

/** Confirmation text for "Delete forever". */
export function deleteForeverMessage(mix: ModeMix): string {
  const end = 'This cannot be undone.';
  if (mix.static === 0) return `Printed copies will stop working and all scan data is removed. ${end}`;
  if (mix.dynamic === 0) {
    return mix.static === 1
      ? `It is removed from your dashboard, but printed copies keep working: a static code holds its data inside the pattern, so nobody can switch it off. ${end}`
      : `They are removed from your dashboard, but printed copies keep working: static codes hold their data inside the pattern, so nobody can switch them off. ${end}`;
  }
  return `Printed dynamic codes will stop working and their scan data is removed. Printed static codes keep working, because their data is inside the pattern. ${end}`;
}
