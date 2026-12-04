/**
 * Custom domains (owner: W-OPS). GET: viewer+; mutations: admin+; requires `customDomain` feature to add.
 *
 * - GET    /domains                    → DomainsResponse
 * - POST   /domains      AddDomainInput → Domain  (creates a Cloudflare custom hostname when CF_API_TOKEN+CF_ZONE_ID
 *                                                 are set; otherwise stored as pending with manual instructions)
 * - POST   /domains/:id/verify         → Domain  (checks the ownership TXT record, then polls Cloudflare / the CNAME)
 *
 * Ownership: every claim gets its own random token; the customer publishes TXT `_qrforge-verify.<hostname>` =
 * `qrforge-verify=<token>` (listed in `verification`, purpose "Ownership check"). A domain only becomes active once
 * that record was seen, so pointing a CNAME at us (or leaving an old one dangling) is not enough for another workspace
 * to take the hostname over. Claims never verified within 7 days are released.
 * - DELETE /domains/:id                → OkResponse
 */
import * as z from 'zod';
import type { ListResponse } from './common';
import type { Domain } from './models';

/** Lower-case hostname with at least one dot, labels 1–63 chars. */
export const HOSTNAME_REGEX = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const AddDomainInputSchema = z.object({
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    // tolerate pasted URLs: strip scheme, path and trailing dot
    .transform((v) =>
      v
        .replace(/^[a-z]+:\/\//, '')
        .replace(/[/?#].*$/, '')
        .replace(/\.$/, ''),
    )
    .refine((v) => HOSTNAME_REGEX.test(v), 'Enter a domain like qr.yourbrand.com'),
});
export type AddDomainInput = z.input<typeof AddDomainInputSchema>;

/** DNS label of the ownership TXT record: `_qrforge-verify.<hostname>`. */
export const DOMAIN_VERIFY_TXT_LABEL = '_qrforge-verify';
/** Value prefix of the ownership TXT record: `qrforge-verify=<token>`. */
export const DOMAIN_VERIFY_TXT_PREFIX = 'qrforge-verify=';

/** Claims whose ownership TXT record never shows up are released after this many days (worker cron). */
export const DOMAIN_CLAIM_DAYS = 7;

export function domainVerifyTxtName(hostname: string): string {
  return `${DOMAIN_VERIFY_TXT_LABEL}.${hostname}`;
}

export interface DomainsResponse extends ListResponse<Domain> {
  /** CNAME target customers point their hostname at (env CUSTOM_DOMAIN_TARGET). */
  cnameTarget: string;
  /** Plan limit (customDomains). */
  limit: number;
}
