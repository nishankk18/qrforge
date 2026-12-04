import { CreateTicketInputSchema, TICKET_TOPICS } from '@qrforge/shared/api';
import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_MAX_BYTES,
  MESSAGES,
  TICKET_LIMITS,
  isValidEmail,
  readPrefill,
  submitErrorMessage,
  validateAttachment,
  validateTicketForm,
  type TicketFormValues,
} from '../contact-validation';

const valid: TicketFormValues = {
  name: 'Ana Silva',
  email: 'ana@example.com',
  topic: 'scanning',
  codeLink: 'q.qrforge.example/abc1234',
  message: 'My printed code opens the old menu.',
};

/** What the server would say about the same values (empty optional strings are dropped, like the worker does). */
function serverAccepts(v: TicketFormValues): boolean {
  return CreateTicketInputSchema.safeParse({ ...v, codeLink: v.codeLink.trim() || undefined }).success;
}

describe('validateTicketForm', () => {
  it('accepts a complete form', () => {
    expect(validateTicketForm(valid, TICKET_TOPICS)).toEqual({});
  });

  it('reports each problem with the schema messages', () => {
    const errors = validateTicketForm(
      { name: '  ', email: 'nope', topic: 'x', codeLink: 'a'.repeat(301), message: 'short' },
      TICKET_TOPICS,
    );
    expect(errors).toEqual({
      name: MESSAGES.name,
      email: MESSAGES.email,
      topic: MESSAGES.topic,
      codeLink: MESSAGES.codeLink,
      message: MESSAGES.message,
    });
  });

  it('agrees with CreateTicketInputSchema on typical inputs', () => {
    const cases: Partial<TicketFormValues>[] = [
      {},
      { name: '' },
      { name: 'a'.repeat(TICKET_LIMITS.nameMax) },
      { name: 'a'.repeat(TICKET_LIMITS.nameMax + 1) },
      { email: 'first.last+tag@sub.example.co.uk' },
      { email: "o'brien@example.ie" },
      { email: 'no-at-sign.example.com' },
      { email: 'two@@example.com' },
      { email: 'spaces in@example.com' },
      { email: 'dot.@example.com' },
      { email: '.dot@example.com' },
      { email: 'a..b@example.com' },
      { email: 'user@localhost' },
      { email: 'user@example.c' },
      { email: ' padded@example.com ' },
      { topic: 'billing' },
      { topic: 'abuse' },
      { topic: 'sales' },
      { codeLink: '' },
      { codeLink: 'x'.repeat(TICKET_LIMITS.codeLinkMax) },
      { codeLink: 'x'.repeat(TICKET_LIMITS.codeLinkMax + 1) },
      { message: 'exactly10!' },
      { message: '   nine char   ' },
      { message: 'm'.repeat(TICKET_LIMITS.messageMax) },
      { message: 'm'.repeat(TICKET_LIMITS.messageMax + 1) },
    ];
    for (const patch of cases) {
      const values = { ...valid, ...patch };
      const client = Object.keys(validateTicketForm(values, TICKET_TOPICS)).length === 0;
      expect({ patch, client }).toEqual({ patch, client: serverAccepts(values) });
    }
  });
});

describe('isValidEmail', () => {
  it('rejects addresses over the length limit', () => {
    expect(isValidEmail(`${'a'.repeat(64)}@${'b'.repeat(186)}.com`)).toBe(false);
  });
});

describe('validateAttachment', () => {
  it('allows no file and supported screenshots', () => {
    expect(validateAttachment(null)).toBeNull();
    expect(validateAttachment({ size: 0, type: '' })).toBeNull();
    expect(validateAttachment({ size: 1000, type: 'image/png' })).toBeNull();
    expect(validateAttachment({ size: ATTACHMENT_MAX_BYTES, type: 'image/webp' })).toBeNull();
  });
  it('rejects other types and large files', () => {
    expect(validateAttachment({ size: 1000, type: 'image/svg+xml' })).toBe(MESSAGES.attachmentType);
    expect(validateAttachment({ size: 1000, type: 'application/pdf' })).toBe(MESSAGES.attachmentType);
    expect(validateAttachment({ size: ATTACHMENT_MAX_BYTES + 1, type: 'image/jpeg' })).toBe(
      MESSAGES.attachmentSize,
    );
  });
});

describe('readPrefill', () => {
  it('reads a known topic and the code link', () => {
    expect(readPrefill('?topic=abuse&code=https%3A%2F%2Fq.example%2Fabc', TICKET_TOPICS)).toEqual({
      topic: 'abuse',
      codeLink: 'https://q.example/abc',
    });
  });
  it('ignores unknown topics and trims long links', () => {
    const out = readPrefill(`?topic=<script>&code=${'x'.repeat(500)}`, TICKET_TOPICS);
    expect(out.topic).toBeUndefined();
    expect(out.codeLink).toHaveLength(TICKET_LIMITS.codeLinkMax);
  });
  it('returns nothing for an empty query', () => {
    expect(readPrefill('', TICKET_TOPICS)).toEqual({});
  });
});

describe('submitErrorMessage', () => {
  it('explains common failures without jargon', () => {
    expect(submitErrorMessage(0)).toMatch(/connection/);
    expect(submitErrorMessage(429)).toMatch(/wait a minute/);
    expect(submitErrorMessage(413)).toMatch(/5 MB/);
    expect(submitErrorMessage(400, 'validation')).toMatch(/highlighted/);
    expect(submitErrorMessage(500)).toMatch(/try again/);
    for (const s of [0, 400, 413, 429, 500]) expect(submitErrorMessage(s)).not.toMatch(/!/);
  });
});
