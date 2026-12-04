import {
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  PLAN_IDS,
  PLANS,
  TRIAL_DAYS,
  YEARLY_DISCOUNT,
  formatLimit,
} from '@qrforge/shared/plans';
import { BRAND } from '@qrforge/shared/brand';
import { QR_TYPE_IDS, QR_TYPES, isModeAllowed } from '@qrforge/shared/qr-types';
import { describe, expect, it } from 'vitest';
import { homeFaq } from '../marketing';
import {
  DYNAMIC_ONLY_TYPES,
  EITHER_MODE_TYPES,
  EXPORT_CONTENTS_TEXT,
  LINK_TYPES,
  LINK_TYPES_TEXT,
  RETENTION_DAYS,
  RETENTION_LABEL,
  RETENTION_MONTHS,
  STATIC_ONLY_TYPES,
  STATIC_TYPES,
  STATIC_TYPES_TEXT,
  durationLabel,
  typeNoun,
} from '../plan-rules';
import {
  YEARLY_DISCOUNT_LABEL,
  comparisonGroups,
  formatUsd,
  intervalPrice,
  joinNames,
  lowestMonthlyPrice,
  planBullets,
  planEndsFaq,
  pricingFaq,
  yearlySavingsCents,
} from '../pricing';

describe('formatUsd', () => {
  it('formats cents as dollars', () => {
    expect(formatUsd(999)).toBe('$9.99');
    expect(formatUsd(34788)).toBe('$347.88');
  });
  it('drops cents on whole amounts only when asked', () => {
    expect(formatUsd(2400)).toBe('$24.00');
    expect(formatUsd(2400, true)).toBe('$24');
    expect(formatUsd(2450, true)).toBe('$24.50');
  });
});

describe('intervalPrice', () => {
  it('matches the SPEC price table for every plan', () => {
    // SPEC §3: monthly / yearly total / yearly per month
    const expected = {
      starter: ['$9.99', '$95.88', '$7.99'],
      advanced: ['$19.99', '$191.88', '$15.99'],
      professional: ['$35.99', '$347.88', '$28.99'],
    } as const;
    for (const id of PLAN_IDS) {
      const [month, yearTotal, yearMonthly] = expected[id];
      expect(intervalPrice(PLANS[id], 'month')).toMatchObject({ perMonth: month, billed: 'Billed monthly' });
      const year = intervalPrice(PLANS[id], 'year');
      expect(year.perMonth).toBe(yearMonthly);
      expect(year.billed).toContain(`Billed ${yearTotal} yearly`);
      expect(year.amount).toBe(yearTotal.slice(1));
    }
  });

  it('shows the yearly saving computed from the plan prices', () => {
    expect(yearlySavingsCents(PLANS.starter)).toBe(
      PLANS.starter.prices.month * 12 - PLANS.starter.prices.year,
    );
    expect(intervalPrice(PLANS.starter, 'year').billed).toBe('Billed $95.88 yearly · you save $24');
    expect(intervalPrice(PLANS.advanced, 'year').billed).toBe('Billed $191.88 yearly · you save $48');
    expect(intervalPrice(PLANS.professional, 'year').billed).toBe('Billed $347.88 yearly · you save $84');
  });

  it('labels the discount from YEARLY_DISCOUNT', () => {
    expect(YEARLY_DISCOUNT_LABEL).toBe(`${Math.round(YEARLY_DISCOUNT * 100)}%`);
  });

  it('knows the cheapest monthly price', () => {
    expect(lowestMonthlyPrice()).toBe(formatUsd(Math.min(...PLAN_IDS.map((id) => PLANS[id].prices.month))));
  });
});

describe('planBullets', () => {
  it('starts every card with the plan limits', () => {
    for (const id of PLAN_IDS) {
      const bullets = planBullets(id);
      const dyn = PLANS[id].limits.dynamicCodes;
      expect(bullets[0]).toBe(
        dyn === null ? 'Unlimited dynamic QR codes' : `${formatLimit(dyn)} dynamic QR codes`,
      );
      expect(bullets[1]).toMatch(/static QR codes \(WiFi, vCard, event, text\)$/);
      expect(new Set(bullets).size).toBe(bullets.length);
    }
  });

  it('says which types the static codes are for (from QR_TYPES)', () => {
    const staticLimit = PLANS.starter.limits.staticCodes;
    expect(planBullets('starter')[1]).toBe(
      `${formatLimit(staticLimit)} static QR codes (${STATIC_TYPES.map(typeNoun).join(', ')})`,
    );
    expect(planBullets('professional')[1]).toBe('Unlimited static QR codes (WiFi, vCard, event, text)');
  });

  it('lists the QR type count on the first plan only', () => {
    expect(planBullets('starter')).toContain(`All ${QR_TYPE_IDS.length} QR types and designs`);
    expect(planBullets('advanced').some((b) => b.includes('QR types'))).toBe(false);
  });

  it('only lists features a plan actually has', () => {
    expect(planBullets('starter').some((b) => /bulk/i.test(b))).toBe(false);
    expect(planBullets('advanced')).toContain(`Bulk create, ${PLANS.advanced.limits.bulkRows} per upload`);
    // the larger bulk limit is repeated on Professional
    expect(planBullets('professional')).toContain(
      `Bulk create, ${PLANS.professional.limits.bulkRows} per upload`,
    );
    expect(planBullets('professional')).toContain('Priority support');
    expect(planBullets('advanced')).not.toContain('Priority support');
  });

  it('lists file storage from the plan limits', () => {
    expect(planBullets('starter')).toContain('100 MB file storage');
    expect(planBullets('advanced')).toContain('1 GB file storage');
    expect(planBullets('professional')).toContain('5 GB file storage');
    const row = comparisonGroups()
      .flatMap((g) => g.rows)
      .find((r) => r.label === 'File storage')!;
    expect(row.values).toEqual({ starter: '100 MB', advanced: '1 GB', professional: '5 GB' });
  });

  it('reads 10,000 scans / month for Starter and unlimited otherwise', () => {
    expect(planBullets('starter')).toContain('10,000 scans / month');
    expect(planBullets('advanced')).toContain('Unlimited scans');
  });
});

describe('comparisonGroups', () => {
  it('has a value for every plan in every row', () => {
    for (const group of comparisonGroups()) {
      expect(group.rows.length).toBeGreaterThan(0);
      for (const row of group.rows) expect(Object.keys(row.values).sort()).toEqual([...PLAN_IDS].sort());
    }
  });

  it('derives values from the plans', () => {
    const rows = comparisonGroups().flatMap((g) => g.rows);
    const byLabel = (label: string) => rows.find((r) => r.label === label)!;
    expect(byLabel('Dynamic QR codes').values).toEqual({ starter: '2', advanced: '50', professional: '250' });
    expect(byLabel('Static QR codes').values.professional).toBe('Unlimited');
    expect(byLabel('Smart redirects').values).toEqual({
      starter: false,
      advanced: false,
      professional: true,
    });
    expect(byLabel('CSV export').values.starter).toBe(false);
    expect(byLabel('Bulk creation from a spreadsheet').values.starter).toBe(false);
    expect(byLabel('Scan analytics').values.advanced).toBe('Full, up to 12 months');
  });

  it('explains that static is only for WiFi, vCard, event and text codes', () => {
    const rows = comparisonGroups().flatMap((g) => g.rows);
    const staticRow = rows.find((r) => r.label === 'Static QR codes')!;
    expect(staticRow.hint).toBe(
      'WiFi, vCard, event and text codes, stored in the pattern. Links are always dynamic.',
    );
    expect(rows.find((r) => r.label === 'Dynamic QR codes')!.hint).toMatch(/^Links, landing pages and files/);
  });
});

describe('plan-rules (derived from QR_TYPES and DATA_RETENTION_AFTER_EXPIRY_DAYS)', () => {
  it('groups the types by mode', () => {
    expect(STATIC_ONLY_TYPES).toEqual(['wifi']);
    expect(EITHER_MODE_TYPES).toEqual(['vcard', 'event', 'text']);
    expect(STATIC_TYPES).toEqual(['wifi', 'vcard', 'event', 'text']);
    expect(LINK_TYPES).toEqual(['url', 'email', 'sms', 'phone', 'location', 'whatsapp']);
    for (const t of LINK_TYPES) {
      expect(isModeAllowed(t, 'static')).toBe(false);
      expect(QR_TYPES[t].hosted).toBe(false);
    }
    expect([...DYNAMIC_ONLY_TYPES, ...EITHER_MODE_TYPES, ...STATIC_ONLY_TYPES].sort()).toEqual(
      [...QR_TYPE_IDS].sort(),
    );
  });

  it('writes type names as sentence nouns', () => {
    expect(STATIC_TYPES_TEXT).toBe('WiFi, vCard, event and text');
    expect(LINK_TYPES_TEXT).toBe('Website URL, email, SMS, phone, location and WhatsApp');
  });

  it('labels the retention period', () => {
    expect(RETENTION_DAYS).toBe(DATA_RETENTION_AFTER_EXPIRY_DAYS);
    expect(RETENTION_LABEL).toBe('1 year');
    expect(RETENTION_MONTHS).toBe(12);
    expect(durationLabel(730)).toBe('2 years');
    expect(durationLabel(180)).toBe('6 months');
    expect(durationLabel(45)).toBe('45 days');
    expect(durationLabel(1)).toBe('1 day');
  });
});

describe('pricingFaq', () => {
  const faq = pricingFaq();
  const text = faq.flatMap((f) => [f.q, ...f.a]).join('\n');

  it('covers the required questions', () => {
    for (const topic of [
      /card/i,
      /trial or subscription ends/i,
      /static and dynamic/i,
      /cancel/i,
      /VAT/i,
      /scan limit/i,
    ]) {
      expect(faq.some((f) => topic.test(f.q))).toBe(true);
    }
  });

  it('uses numbers from the shared plans', () => {
    expect(text).toContain(`${TRIAL_DAYS} days`);
    expect(text).toContain(formatLimit(PLANS.starter.limits.scansPerMonth));
    expect(text).toContain('Polar');
    expect(text).not.toMatch(/!/);
  });

  it('describes an ended plan by the current rules', () => {
    const ends = planEndsFaq().a.join('\n');
    expect(ends).toContain('"expired" page');
    // files: not served through our links any more, but copies already downloaded or cached may remain (TRUTH-12)
    expect(ends).toContain(`files you uploaded are no longer served through ${BRAND.name} links`);
    expect(ends).toContain('copies people already downloaded or cached may remain');
    expect(ends).not.toMatch(/go offline|stop being served/);
    // what owners and admins can still download (TRUTH-03), and that renewing restores the workspace as it was
    expect(ends).toContain(
      `owners and admins can download the workspace's ${EXPORT_CONTENTS_TEXT} as a JSON file.`,
    );
    expect(ends).toContain('Uploaded files are not included.');
    expect(ends).toContain('everything comes back as you left it');
    expect(ends).toContain('its short links are never given to anyone else');
    expect(ends).toContain('locked except for billing, data export and support');
    expect(ends).toContain(`We keep everything for ${RETENTION_LABEL}.`);
    expect(ends).toContain('same short links');
    expect(ends).toContain(`After ${RETENTION_LABEL}, the workspace and its data are deleted`);
    expect(ends).toContain(`Static ${STATIC_TYPES_TEXT} codes keep working`);
    // the old rule (paused page, nothing ever deleted, static codes "forever") is gone everywhere
    expect(text).not.toMatch(/paused/i);
    expect(text).not.toMatch(/nothing is deleted/i);
    expect(text).not.toMatch(/forever/i);
    expect(text).not.toMatch(/never (stop|break)/i);
  });

  it('keeps the scan-limit answer about the scan limit only', () => {
    const scan = faq.find((f) => /scan limit/i.test(f.q))!.a.join('\n');
    expect(scan).toMatch(/^Reaching the limit does not switch your codes off\./);
    expect(scan).toContain('we keep redirecting every scan');
  });

  it('names the static and link types from QR_TYPES', () => {
    const answer = faq.find((f) => /static and dynamic/i.test(f.q))!.a.join('\n');
    expect(answer).toContain(`Static is available for ${STATIC_TYPES_TEXT} codes.`);
    expect(answer).toContain(`Codes that open a link are always dynamic: ${LINK_TYPES_TEXT}.`);
    expect(answer).toContain('nobody can change it or switch it off');
  });

  it('is also asked on the home page', () => {
    const home = homeFaq();
    expect(home).toContainEqual(planEndsFaq());
    expect(home.flatMap((f) => f.a).join('\n')).not.toMatch(/paused|nothing is deleted|forever/i);
  });
});

describe('joinNames', () => {
  it('joins names naturally', () => {
    expect(joinNames([])).toBe('');
    expect(joinNames(['A'])).toBe('A');
    expect(joinNames(['A', 'B'])).toBe('A and B');
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B and C');
  });
});
