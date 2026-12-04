/**
 * Hosted landing-page templates (SPEC §4, §8.4) — plain template strings, mobile-first, inline CSS from the shared
 * tokens, theme colour from `content.theme`.
 *
 * Content comes from D1 and was validated on write, but templates still read it defensively (a schema tightened
 * later must never crash a printed code): every text goes through `e()`, every link through a URL guard.
 * The route adds the document shell, footer, pixels and preview notes (see pages.ts `landingDocument`).
 */
import {
  SOCIAL_NETWORK_LABELS,
  couponEnded,
  dayKey,
  eventInstant,
  isValidTimeZone,
  parseVideoEmbed,
  truncate,
  type AppStoreContent,
  type CouponContent,
  type EventContent,
  type FeedbackContent,
  type ImagesContent,
  type LinksContent,
  type MenuContent,
  type Mp3Content,
  type PdfContent,
  type QrTypeId,
  type SocialContent,
  type SocialNetwork,
  type TextContent,
  type VCardContent,
  type VideoContent,
} from '@qrforge/shared';
import { COLORS, FONTS } from '@qrforge/shared';
import type { Env } from '../env';
import {
  apiFileUrl,
  arr,
  e,
  fileUrl,
  httpHref,
  linkHref,
  mailtoHref,
  mapsHref,
  s,
  telHref,
  themeFrom,
  type Theme,
} from './html';
import { icon, socialIcon } from './icons';

const C = COLORS;

export interface FeedbackView {
  state: 'form' | 'thanks';
  /** Top-of-form error message. */
  error?: string;
  /** Previously submitted values (re-filled after a validation error). */
  values?: { rating?: string; comment?: string; email?: string };
}

export interface LandingContext {
  env: Pick<Env, 'API_URL' | 'FILES_PUBLIC_URL'>;
  /** Validated slug (path-safe). */
  slug: string;
  nonce: string;
  now: number;
  feedback?: FeedbackView;
  /**
   * Signed page-view token (scan/viewtoken.ts) added to this page's own sub-resources (contact.vcf, event.ics, the
   * feedback form), so the visitor who used the last allowed scan can still use them.
   */
  viewToken?: string | null;
  /** Visitor's IANA time zone (request.cf.timezone) for date-only rules such as a coupon's last day. */
  timeZone?: string | null;
}

export interface LandingPage {
  title: string;
  theme: Theme;
  /** Header + main (the route appends preview notes before and the footer after). */
  body: string;
  css: string;
  /** Dialogs / nonce'd scripts placed at the end of <body>. */
  tail: string;
}

type Loose<T> = { [K in keyof T]?: unknown };

function basePath(ctx: LandingContext): string {
  return `/${encodeURIComponent(ctx.slug)}`;
}

/** Path of one of this page's sub-resources, carrying the page-view token when there is one. */
function subPath(ctx: LandingContext, name: 'contact.vcf' | 'event.ics' | 'feedback'): string {
  const v = ctx.viewToken ? `?v=${encodeURIComponent(ctx.viewToken)}` : '';
  return `${basePath(ctx)}/${name}${v}`;
}

/**
 * Files live on the API origin, so the HTML `download` attribute is ignored there (cross-origin). `?dl=<name>` makes
 * /f/ answer with `Content-Disposition: attachment` (routes/files.ts) — a real download on every browser.
 */
function downloadHref(url: string, fileName: string): string {
  return `${url}?dl=${encodeURIComponent(fileName.slice(0, 120))}`;
}

/** Memoised Intl formatters (constructing one costs ~35 µs of the 10 ms CPU budget). */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(key: string, make: () => Intl.DateTimeFormat): Intl.DateTimeFormat {
  let f = formatters.get(key);
  if (!f) {
    if (formatters.size > 200) formatters.clear();
    f = make();
    formatters.set(key, f);
  }
  return f;
}

/** 'YYYY-MM-DD' of `ts` in `timeZone` (UTC when the zone is missing or unknown). */
export function localDayKey(ts: number, timeZone: string | null | undefined): string {
  if (!timeZone || !isValidTimeZone(timeZone)) return dayKey(ts);
  const parts = formatter(`day|${timeZone}`, () =>
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }),
  ).formatToParts(ts);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const key = `${get('year')}-${get('month')}-${get('day')}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : dayKey(ts);
}

function page(title: string, theme: unknown, body: string, css = '', tail = ''): LandingPage {
  return { title: title || 'QR code', theme: themeFrom(theme), body, css, tail };
}

/** First character of a string (surrogate-pair safe), upper-cased. */
function initial(v: string): string {
  return (Array.from(v)[0] ?? '').toUpperCase();
}

function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

function paragraph(text: string, cls = 'pre'): string {
  return text ? `<p class="${cls}">${e(text)}</p>` : '';
}

/** Round avatar image or an initials placeholder. */
function avatar(src: string | null, fallbackText: string): string {
  if (src) return `<img class="avatar" src="${e(src)}" alt="" width="96" height="96">`;
  return fallbackText ? `<div class="avatar ph" aria-hidden="true">${e(fallbackText)}</div>` : '';
}

// ───────────────────────── vCard ─────────────────────────

function vcardPage(c: Loose<VCardContent>, ctx: LandingContext): LandingPage {
  const first = s(c.firstName);
  const last = s(c.lastName);
  const name = [first, last].filter(Boolean).join(' ') || 'Contact';
  const sub = [s(c.title), s(c.org)].filter(Boolean).join(' · ');
  const phones = arr<{ label?: unknown; number?: unknown }>(c.phones)
    .map((p) => ({ label: s(p?.label) || 'Phone', text: s(p?.number), href: telHref(p?.number) }))
    .filter((p) => p.href);
  const emails = arr<{ label?: unknown; email?: unknown }>(c.emails)
    .map((m) => ({ label: s(m?.label) || 'Email', text: s(m?.email), href: mailtoHref(m?.email) }))
    .filter((m) => m.href);
  const website = httpHref(c.website);
  const a = (c.address && typeof c.address === 'object' ? c.address : {}) as Record<string, unknown>;
  const addressLines = [
    s(a.street),
    [s(a.postcode), s(a.city)].filter(Boolean).join(' '),
    s(a.region),
    s(a.country),
  ].filter(Boolean);
  const note = s(c.note);

  const quick: string[] = [];
  if (phones[0]) quick.push(`<a class="btn alt" href="${e(phones[0].href)}">${icon('phone')}Call</a>`);
  if (emails[0]) quick.push(`<a class="btn alt" href="${e(emails[0].href)}">${icon('mail')}Email</a>`);
  if (website) quick.push(`<a class="btn alt" href="${e(website)}">${icon('globe')}Website</a>`);

  const rows: string[] = [];
  for (const p of phones) {
    rows.push(
      `<li>${icon('phone')}<div><span class="lbl">${e(p.label)}</span><a href="${e(p.href)}">${e(p.text)}</a></div></li>`,
    );
  }
  for (const m of emails) {
    rows.push(
      `<li>${icon('mail')}<div><span class="lbl">${e(m.label)}</span><a href="${e(m.href)}">${e(m.text)}</a></div></li>`,
    );
  }
  if (website) {
    rows.push(
      `<li>${icon('globe')}<div><span class="lbl">Website</span><a href="${e(website)}">${e(displayUrl(website))}</a></div></li>`,
    );
  }
  if (addressLines.length) {
    rows.push(
      `<li>${icon('pin')}<div><span class="lbl">Address</span><a href="${e(mapsHref(addressLines.join(', ')))}">${addressLines
        .map(e)
        .join('<br>')}</a></div></li>`,
    );
  }
  if (note)
    rows.push(
      `<li>${icon('note')}<div><span class="lbl">Note</span><span class="pre">${e(note)}</span></div></li>`,
    );

  const body =
    `<header class="hero center">${avatar(fileUrl(ctx.env, c.photoKey), initial(first) + initial(last))}` +
    `<h1>${e(name)}</h1>${sub ? `<p>${e(sub)}</p>` : ''}</header>` +
    `<main class="main"><a class="btn" href="${e(subPath(ctx, 'contact.vcf'))}">${icon('download')}Save contact</a>` +
    (quick.length ? `<nav class="row" aria-label="Contact options">${quick.join('')}</nav>` : '') +
    (rows.length ? `<ul class="card list">${rows.join('')}</ul>` : '') +
    `</main>`;
  return page(name, c.theme, body, '.row .btn{padding:10px 8px;font-size:15px}');
}

// ───────────────────────── PDF ─────────────────────────

function pdfPage(c: Loose<PdfContent>, ctx: LandingContext): LandingPage {
  const fileName = s(c.fileName) || 'document.pdf';
  const title = s(c.title) || fileName;
  const url = fileUrl(ctx.env, c.fileKey);
  const download = apiFileUrl(ctx.env, c.fileKey);
  const body =
    `<header class="hero tall"><span class="kicker">PDF</span><h1>${e(title)}</h1></header>` +
    `<main class="main">${paragraph(s(c.description))}` +
    `<div class="card file">${icon('file', 28)}<span>${e(fileName)}</span></div>` +
    (url
      ? `<a class="btn" href="${e(url)}">${e(s(c.buttonLabel) || 'Open PDF')}</a>` +
        `<a class="btn alt" href="${e(downloadHref(download ?? url, fileName))}" download="${e(fileName)}">${icon('download')}Download</a>`
      : `<p class="err">This file is not available right now.</p>`) +
    `</main>`;
  return page(
    title,
    c.theme,
    body,
    `.file{display:flex;align-items:center;gap:12px;font-weight:600;overflow-wrap:anywhere}.file .i{color:${C.muted}}`,
  );
}

// ───────────────────────── Menu (docs/design/ScanMenu.dc.html) ─────────────────────────

const MENU_CSS = `.logo{width:56px;height:56px;border-radius:14px;object-fit:cover;background:${C.surface};margin-bottom:6px}
.chips{display:flex;gap:8px;padding:16px 20px;overflow-x:auto;border-bottom:1px solid ${C.line};scrollbar-width:none}
.chips a{flex:none;display:flex;align-items:center;min-height:38px;padding:8px 14px;border-radius:999px;background:${C.surface};border:1px solid ${C.line};color:${C.ink};font-size:14px;text-decoration:none}
.chips a:hover,.chips a:first-child{background:${C.ink};border-color:${C.ink};color:#FFFFFF}
.menu{gap:24px}.menu section{scroll-margin-top:12px}.items{list-style:none;margin:0;padding:0}
.item{display:flex;gap:14px;padding:16px 0;border-bottom:1px solid #EFECE4}
.item .grow{flex:1;display:flex;flex-direction:column;gap:4px;min-width:0}.item .name{font-weight:600;overflow-wrap:anywhere}
.item .desc{font-size:14px;color:${C.muted};line-height:1.4}.item .price{font-weight:600;white-space:nowrap}
.tags{display:flex;flex-wrap:wrap;gap:6px;list-style:none;margin:2px 0 0;padding:0}
.tags li{font-size:12px;padding:2px 8px;border-radius:999px;background:${C.sand};color:${C.ink2}}
.hours{font-size:14px}.actions{padding:16px 20px 8px;display:flex;gap:10px}`;

function formatPrice(price: string, currency: string): string {
  if (!price) return '';
  if (!currency || !/\d/.test(price) || price.startsWith(currency)) return price;
  return /^[A-Za-z]{2,}$/.test(currency) ? `${currency} ${price}` : `${currency}${price}`;
}

function menuPage(c: Loose<MenuContent>, ctx: LandingContext): LandingPage {
  const business = s(c.businessName) || 'Menu';
  const title = s(c.title);
  const currency = s(c.currency);
  const sections = arr<{ name?: unknown; items?: unknown }>(c.sections).filter(
    (x) => x && typeof x === 'object',
  );
  const chips = sections
    .map((sec, i) => `<a href="#s${i}">${e(s(sec.name) || `Section ${i + 1}`)}</a>`)
    .join('');
  const sectionHtml = sections
    .map((sec, i) => {
      const items = arr<{ name?: unknown; description?: unknown; price?: unknown; tags?: unknown }>(sec.items)
        .filter((it) => it && typeof it === 'object' && s(it.name))
        .map((it) => {
          const tags = arr(it.tags).map(s).filter(Boolean);
          const price = formatPrice(s(it.price), currency);
          return (
            `<li class="item"><div class="grow"><span class="name">${e(s(it.name))}</span>` +
            (s(it.description) ? `<span class="desc">${e(s(it.description))}</span>` : '') +
            (tags.length ? `<ul class="tags">${tags.map((t) => `<li>${e(t)}</li>`).join('')}</ul>` : '') +
            `</div>${price ? `<span class="price">${e(price)}</span>` : ''}</li>`
          );
        })
        .join('');
      return `<section id="s${i}" aria-labelledby="s${i}h"><h2 id="s${i}h">${e(s(sec.name) || `Section ${i + 1}`)}</h2><ul class="items">${items}</ul></section>`;
    })
    .join('');
  const tel = telHref(c.phone);
  const maps = httpHref(c.mapsUrl);
  const logo = fileUrl(ctx.env, c.logoKey);
  const actions =
    tel || maps
      ? `<div class="actions">${tel ? `<a class="btn" href="${e(tel)}">${icon('phone')}Call to book</a>` : ''}${
          maps ? `<a class="btn alt" href="${e(maps)}">${icon('pin')}Directions</a>` : ''
        }</div>`
      : '';
  const heading = title
    ? `<span class="kicker">${e(business)}</span><h1>${e(title)}</h1>`
    : `<h1>${e(business)}</h1>`;
  const body =
    `<header class="hero tall">${logo ? `<img class="logo" src="${e(logo)}" alt="">` : ''}${heading}${s(c.hours) ? `<span class="hours">${e(s(c.hours))}</span>` : ''}</header>` +
    (sections.length > 1 ? `<nav class="chips" aria-label="Menu sections">${chips}</nav>` : '') +
    `<main class="main menu">${sectionHtml || '<p class="muted">The menu is empty right now.</p>'}</main>${actions}`;
  return page(title ? `${business} – ${title}` : business, c.theme, body, MENU_CSS);
}

// ───────────────────────── Link list & social ─────────────────────────

function linksPage(c: Loose<LinksContent>, ctx: LandingContext): LandingPage {
  const title = s(c.title) || 'Links';
  const links = arr<{ label?: unknown; url?: unknown }>(c.links)
    .map((l) => ({ label: s(l?.label), href: linkHref(l?.url) }))
    .filter((l) => l.label && l.href);
  const body =
    `<header class="hero center">${avatar(fileUrl(ctx.env, c.avatarKey), '')}<h1>${e(title)}</h1>${
      s(c.bio) ? `<p class="pre">${e(s(c.bio))}</p>` : ''
    }</header>` +
    `<main class="main"><ul class="stack">${links
      .map((l) => `<li><a class="btn" href="${e(l.href!)}">${e(l.label)}</a></li>`)
      .join('')}</ul></main>`;
  return page(title, c.theme, body);
}

function socialPage(c: Loose<SocialContent>, ctx: LandingContext): LandingPage {
  const title = s(c.title) || 'Social media';
  const profiles = arr<{ network?: unknown; url?: unknown }>(c.profiles)
    .map((p) => ({ network: s(p?.network), href: httpHref(p?.url) }))
    .filter((p) => p.href);
  const items = profiles
    .map((p) => {
      const label = SOCIAL_NETWORK_LABELS[p.network as SocialNetwork] ?? 'Profile';
      return `<li><a class="btn alt social" href="${e(p.href!)}">${socialIcon(p.network)}<span>${e(label)}</span></a></li>`;
    })
    .join('');
  const body = `<header class="hero center">${avatar(fileUrl(ctx.env, c.avatarKey), '')}<h1>${e(title)}</h1>${
    s(c.bio) ? `<p class="pre">${e(s(c.bio))}</p>` : ''
  }</header><main class="main"><ul class="stack">${items}</ul></main>`;
  return page(
    title,
    c.theme,
    body,
    '.social{justify-content:flex-start}.social span{flex:1;text-align:center;margin-right:22px}',
  );
}

// ───────────────────────── App stores ─────────────────────────

function appStorePage(c: Loose<AppStoreContent>, ctx: LandingContext): LandingPage {
  const name = s(c.appName) || 'App';
  const ios = httpHref(c.iosUrl);
  const android = httpHref(c.androidUrl);
  const fallback = httpHref(c.fallbackUrl);
  const iconUrl = fileUrl(ctx.env, c.iconKey);
  const buttons = [
    ios ? `<li><a class="btn" href="${e(ios)}">${icon('apple')}Download on the App Store</a></li>` : '',
    android ? `<li><a class="btn" href="${e(android)}">${icon('play')}Get it on Google Play</a></li>` : '',
    fallback ? `<li><a class="btn alt" href="${e(fallback)}">${icon('globe')}Visit the website</a></li>` : '',
  ].join('');
  const body =
    `<header class="hero center">${iconUrl ? `<img class="appicon" src="${e(iconUrl)}" alt="" width="88" height="88">` : `<div class="appicon ph" aria-hidden="true">${icon('smartphone', 36)}</div>`}` +
    `<h1>${e(name)}</h1>${s(c.description) ? `<p class="pre">${e(s(c.description))}</p>` : ''}</header>` +
    `<main class="main"><p class="muted center">Choose your app store.</p><ul class="stack">${buttons}</ul></main>`;
  return page(
    name,
    c.theme,
    body,
    `.appicon{width:88px;height:88px;border-radius:20px;object-fit:cover;background:${C.surface};color:${C.ink}}`,
  );
}

// ───────────────────────── Images (gallery + <dialog> lightbox) ─────────────────────────

const IMAGES_CSS = `.g{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;list-style:none;margin:0;padding:0}
.g a{display:block;aspect-ratio:1;border-radius:12px;overflow:hidden;background:${C.sand}}
.g img{width:100%;height:100%;object-fit:cover;display:block}
dialog{padding:0;border:0;background:transparent;max-width:100vw;max-height:100vh;width:100%;height:100%}
dialog::backdrop{background:rgba(23,23,27,.92)}
.lb{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:16px}
.lb img{max-height:78vh;max-width:100%;width:auto;border-radius:8px}
.lb .bar{display:flex;gap:12px;align-items:center;color:#FFFFFF}
.lb button{min-width:44px;min-height:44px;border-radius:999px;border:1px solid rgba(255,255,255,.5);background:transparent;color:#FFFFFF;display:flex;align-items:center;justify-content:center;cursor:pointer}
.lb button:focus-visible{outline:2px solid #FFFFFF}`;

function imagesPage(c: Loose<ImagesContent>, ctx: LandingContext): LandingPage {
  const title = s(c.title) || 'Gallery';
  const urls = arr(c.imageKeys)
    .map((k) => fileUrl(ctx.env, k))
    .filter((u): u is string => !!u);
  const n = urls.length;
  const grid = urls
    .map(
      (u, i) =>
        `<li><a href="${e(u)}"><img src="${e(u)}" alt="${e(`${title}, photo ${i + 1} of ${n}`)}" loading="${i < 4 ? 'eager' : 'lazy'}" decoding="async"></a></li>`,
    )
    .join('');
  const body =
    `<header class="hero"><h1>${e(title)}</h1>${s(c.description) ? `<p class="pre">${e(s(c.description))}</p>` : ''}</header>` +
    `<main class="main">${n ? `<ul class="g" id="g">${grid}</ul>` : '<p class="muted">No photos yet.</p>'}</main>`;
  const tail = n
    ? `<dialog id="lb" aria-label="Photo viewer"><div class="lb"><img alt=""><div class="bar">` +
      `<button type="button" data-a="-1" aria-label="Previous photo">${icon('chevronLeft')}</button><span id="lbc" aria-live="polite"></span>` +
      `<button type="button" data-a="1" aria-label="Next photo">${icon('chevronRight')}</button>` +
      `<button type="button" data-a="0" aria-label="Close">${icon('close')}</button></div></div></dialog>` +
      `<script nonce="${ctx.nonce}">(()=>{const d=document.getElementById('lb');if(!d||!d.showModal)return;` +
      `const im=d.querySelector('img'),c=document.getElementById('lbc'),ls=[...document.querySelectorAll('#g a')];let i=0;` +
      `const show=n=>{i=(n+ls.length)%ls.length;im.src=ls[i].href;im.alt=ls[i].querySelector('img').alt;c.textContent=(i+1)+' / '+ls.length};` +
      `ls.forEach((a,n)=>a.addEventListener('click',ev=>{ev.preventDefault();show(n);d.showModal()}));` +
      `d.addEventListener('click',ev=>{const b=ev.target.closest('button');if(b){const a=+b.dataset.a;a?show(i+a):d.close()}else if(ev.target===d)d.close()});` +
      `d.addEventListener('keydown',ev=>{if(ev.key==='ArrowLeft')show(i-1);if(ev.key==='ArrowRight')show(i+1)})})()</script>`
    : '';
  return page(title, c.theme, body, IMAGES_CSS, tail);
}

// ───────────────────────── Video & MP3 ─────────────────────────

function videoPage(c: Loose<VideoContent>, ctx: LandingContext): LandingPage {
  const title = s(c.title) || 'Video';
  const embed = httpHref(c.videoUrl) ? parseVideoEmbed(s(c.videoUrl)) : null;
  const file = fileUrl(ctx.env, c.fileKey);
  let player = '<p class="err">This video is not available right now.</p>';
  if (embed) {
    player =
      `<div class="frame"><iframe src="${e(embed.embedUrl)}" title="${e(title)}" loading="lazy" ` +
      `allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" ` +
      `referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`;
  } else if (file) {
    player = `<div class="frame"><video src="${e(file)}" controls playsinline preload="metadata"></video></div>`;
  }
  const body =
    `<header class="hero"><h1>${e(title)}</h1></header>` +
    `<main class="main">${player}${paragraph(s(c.description))}</main>`;
  return page(
    title,
    c.theme,
    body,
    '.frame{position:relative;aspect-ratio:16/9;border-radius:14px;overflow:hidden;background:#000}.frame iframe,.frame video{position:absolute;inset:0;width:100%;height:100%;border:0}',
  );
}

/** "Artist - Title.mp3" (extension taken from the stored file). */
function audioFileName(title: string, artist: string, url: string): string {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(url)?.[1] ?? 'mp3';
  return `${artist ? `${artist} - ` : ''}${title}.${ext}`;
}

function mp3Page(c: Loose<Mp3Content>, ctx: LandingContext): LandingPage {
  const title = s(c.title) || 'Audio';
  const artist = s(c.artist);
  const audio = fileUrl(ctx.env, c.fileKey);
  const audioDownload = apiFileUrl(ctx.env, c.fileKey);
  const cover = fileUrl(ctx.env, c.coverKey);
  const body =
    `<header class="hero center">${
      cover
        ? `<img class="cover" src="${e(cover)}" alt="" width="200" height="200">`
        : `<div class="cover ph" aria-hidden="true">${icon('music', 56)}</div>`
    }<h1>${e(title)}</h1>${artist ? `<p>${e(artist)}</p>` : ''}</header>` +
    `<main class="main">${
      audio
        ? `<audio src="${e(audio)}" controls preload="metadata"></audio><a class="btn alt" href="${e(downloadHref(audioDownload ?? audio, audioFileName(title, artist, audio)))}" download>${icon('download')}Download</a>`
        : '<p class="err">This audio file is not available right now.</p>'
    }</main>`;
  return page(
    artist ? `${title} – ${artist}` : title,
    c.theme,
    body,
    `.cover{width:200px;height:200px;border-radius:16px;object-fit:cover;background:${C.surface};color:${C.ink};margin-bottom:8px}audio{width:100%}`,
  );
}

// ───────────────────────── Coupon ─────────────────────────

const COUPON_CSS = `.coupon{border:2px dashed ${C.line2};display:flex;flex-direction:column;gap:12px}
details>summary{list-style:none;cursor:pointer}details>summary::-webkit-details-marker{display:none}
.code{font-family:${FONTS.mono};font-size:24px;font-weight:600;letter-spacing:.08em;padding:14px;border-radius:12px;background:${C.sand};text-align:center;overflow-wrap:anywhere;margin-top:10px}
.reveal[open]>summary{display:none}.terms summary{font-weight:600;color:var(--link);text-decoration:underline}
.terms p{margin:8px 0 0;font-size:14px;color:${C.muted}}#copy{margin-top:10px}`;

function formatDay(day: string): string {
  const ts = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ts)) return day;
  return formatter('coupon-day', () =>
    new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
  ).format(ts);
}

function couponPage(c: Loose<CouponContent>, ctx: LandingContext): LandingPage {
  const business = s(c.businessName) || 'Coupon';
  const headline = s(c.headline) || 'Special offer';
  const code = s(c.code);
  const expires = /^\d{4}-\d{2}-\d{2}$/.test(s(c.expiresOn)) ? s(c.expiresOn) : '';
  // "Valid until <day>" means until the end of that day where the visitor is (the coupon has no zone of its own;
  // the visitor is almost always where the shop is). Without a zone: UTC.
  const ended = couponEnded(expires, localDayKey(ctx.now, ctx.timeZone));
  const button = httpHref(c.buttonUrl);
  const terms = s(c.terms);
  let codeHtml = '';
  if (code && !ended) {
    codeHtml =
      `<details class="reveal"><summary class="btn">Show code</summary><div class="code" id="cc">${e(code)}</div>` +
      `<button type="button" class="btn alt" id="copy" hidden>${icon('copy')}<span>Copy code</span></button></details>`;
  }
  const body =
    `<header class="hero tall"><span class="kicker">${e(business)}</span><h1>${e(headline)}</h1></header>` +
    `<main class="main"><div class="card coupon">${paragraph(s(c.description))}` +
    (expires
      ? ended
        ? `<p class="err">This offer ended on ${e(formatDay(expires))}.</p>`
        : `<p class="muted">Valid until ${e(formatDay(expires))}</p>`
      : '') +
    `${codeHtml}</div>` +
    (button && !ended
      ? `<a class="btn" href="${e(button)}">${e(s(c.buttonLabel) || 'Use this offer')}</a>`
      : '') +
    (terms
      ? `<details class="terms"><summary>Terms and conditions</summary><p class="pre">${e(terms)}</p></details>`
      : '') +
    `</main>`;
  const tail = codeHtml
    ? `<script nonce="${ctx.nonce}">(()=>{const b=document.getElementById('copy');if(!b||!navigator.clipboard)return;b.hidden=false;` +
      `b.addEventListener('click',()=>{navigator.clipboard.writeText(document.getElementById('cc').textContent).then(()=>{b.querySelector('span').textContent='Copied'},()=>{})})})()</script>`
    : '';
  return page(`${business} – ${headline}`, c.theme, body, COUPON_CSS, tail);
}

// ───────────────────────── Event ─────────────────────────

const LOCAL_WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;

interface EventPoint {
  ts: number;
  zone: string;
  allDay: boolean;
  /** Wall time without a zone: show it as written, without a zone name. */
  floating: boolean;
}

function eventPoint(value: string, tz: string | undefined): EventPoint | null {
  const v = value.trim();
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const ts = Date.parse(`${v}T00:00:00Z`);
    return Number.isNaN(ts) ? null : { ts, zone: 'UTC', allDay: true, floating: true };
  }
  const validTz = tz && isValidTimeZone(tz) ? tz : null;
  const m = v.match(LOCAL_WALL_RE);
  if (m && !validTz) {
    const ts = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
    return { ts, zone: 'UTC', allDay: false, floating: true };
  }
  const ts = eventInstant(v, validTz);
  if (Number.isNaN(ts)) return null;
  return { ts, zone: validTz ?? 'UTC', allDay: false, floating: false };
}

function fmtDate(p: EventPoint): string {
  return formatter(`date|${p.zone}`, () =>
    new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: p.zone,
    }),
  ).format(p.ts);
}

function fmtTime(p: EventPoint, withZone: boolean): string {
  const zoned = withZone && !p.floating;
  return formatter(`time|${p.zone}|${zoned ? 1 : 0}`, () =>
    new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: p.zone,
      ...(zoned ? { timeZoneName: 'short' as const } : {}),
    }),
  ).format(p.ts);
}

/** "Saturday, July 18, 2026 · 6:00 PM – 11:00 PM GMT+2" (never throws). */
export function formatEventWhen(start: string, end: string | undefined, tz: string | undefined): string {
  try {
    const a = eventPoint(start, tz);
    if (!a) return start;
    const b = end ? eventPoint(end, tz) : null;
    if (a.allDay) {
      if (!b || fmtDate(a) === fmtDate(b)) return fmtDate(a);
      return `${fmtDate(a)} – ${fmtDate(b)}`;
    }
    if (!b) return `${fmtDate(a)} · ${fmtTime(a, true)}`;
    if (fmtDate(a) === fmtDate(b)) return `${fmtDate(a)} · ${fmtTime(a, false)} – ${fmtTime(b, true)}`;
    return `${fmtDate(a)} · ${fmtTime(a, false)} – ${fmtDate(b)} · ${fmtTime(b, true)}`;
  } catch {
    return start;
  }
}

function eventPage(c: Loose<EventContent>, ctx: LandingContext): LandingPage {
  const title = s(c.title) || 'Event';
  const when = formatEventWhen(s(c.start), s(c.end) || undefined, s(c.tz) || undefined);
  const location = s(c.location);
  const url = httpHref(c.url);
  const rows = [
    when ? `<li>${icon('calendar')}<div><span class="lbl">When</span><span>${e(when)}</span></div></li>` : '',
    location
      ? `<li>${icon('pin')}<div><span class="lbl">Where</span><a href="${e(mapsHref(location))}">${e(location)}</a></div></li>`
      : '',
  ].join('');
  const body =
    `<header class="hero tall"><span class="kicker">Event</span><h1>${e(title)}</h1></header>` +
    `<main class="main">${rows ? `<ul class="card list">${rows}</ul>` : ''}${paragraph(s(c.description))}` +
    `<a class="btn" href="${e(subPath(ctx, 'event.ics'))}">${icon('calendar')}Add to calendar</a>` +
    (url ? `<a class="btn alt" href="${e(url)}">${icon('globe')}Event website</a>` : '') +
    `</main>`;
  return page(title, c.theme, body);
}

// ───────────────────────── Feedback ─────────────────────────

const FEEDBACK_CSS = `.stars{border:0;margin:0;padding:0;min-width:0}.stars legend{font-weight:600;font-size:18px;padding:0;margin-bottom:10px}
.opts{display:flex;gap:4px}.opts label{display:flex;padding:4px;border-radius:10px;cursor:pointer;color:${C.muted}}
.opts input{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.opts svg{fill:none}.opts input:checked+svg,.opts label:has(input:checked) svg,.opts label:has(~label input:checked) svg{fill:${C.amber};color:${C.warnInk}}
.opts label:has(input:focus-visible){outline:2px solid var(--link);outline-offset:1px}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}.hint{font-weight:400;color:${C.muted}}`;

function feedbackPage(c: Loose<FeedbackContent>, ctx: LandingContext): LandingPage {
  const business = s(c.businessName) || 'Feedback';
  const question = s(c.question) || 'How was your visit?';
  const view = ctx.feedback ?? { state: 'form' };
  if (view.state === 'thanks') {
    const body =
      `<header class="hero"><span class="kicker">${e(business)}</span><h1>${e(s(c.thankYou) || 'Thank you')}</h1></header>` +
      `<main class="main center"><div class="badge ok">${icon('check', 32)}</div><p>Your feedback was sent to ${e(business)}.</p></main>`;
    return page(`${business} – thank you`, c.theme, body, FEEDBACK_CSS);
  }
  const v = view.values ?? {};
  const rating = Number(v.rating);
  const stars = [1, 2, 3, 4, 5]
    .map(
      (n) =>
        `<label><input type="radio" name="rating" value="${n}"${n === 1 ? ' required' : ''}${rating === n ? ' checked' : ''}>` +
        `${icon('star', 36)}<span class="sr">${n} star${n === 1 ? '' : 's'}</span></label>`,
    )
    .join('');
  const body =
    `<header class="hero"><span class="kicker">Feedback</span><h1>${e(business)}</h1></header>` +
    `<main class="main"><form class="card form" method="post" action="${basePath(ctx)}/feedback">` +
    (ctx.viewToken ? `<input type="hidden" name="v" value="${e(ctx.viewToken)}">` : '') +
    (view.error ? `<p class="err" role="alert">${e(view.error)}</p>` : '') +
    `<fieldset class="stars"><legend>${e(question)}</legend><div class="opts">${stars}</div></fieldset>` +
    `<label for="fb-comment">Anything else? <span class="hint">(optional)</span></label>` +
    `<textarea id="fb-comment" name="comment" rows="4" maxlength="2000">${e(v.comment ?? '')}</textarea>` +
    (c.askEmail === true
      ? `<label for="fb-email">Your email <span class="hint">(optional, if you want a reply)</span></label>` +
        `<input id="fb-email" name="email" type="email" autocomplete="email" maxlength="254" value="${e(v.email ?? '')}">`
      : '') +
    `<div class="hp" aria-hidden="true"><label for="fb-website">Leave this empty</label>` +
    `<input id="fb-website" name="website" tabindex="-1" autocomplete="off"></div>` +
    `<button class="btn" type="submit">Send feedback</button></form></main>`;
  return page(business, c.theme, body, FEEDBACK_CSS);
}

// ───────────────────────── Text ─────────────────────────

function textPage(c: Loose<TextContent>): LandingPage {
  const text = s(c.text);
  const firstLine = text.split(/\r?\n/)[0] ?? '';
  const body = `<main class="main"><h1 class="sr">Message</h1><div class="card text pre">${e(text)}</div></main>`;
  return page(truncate(firstLine, 60) || 'Message', c.theme, body, '.text{font-size:18px;line-height:1.6}');
}

// ───────────────────────── dispatcher ─────────────────────────

/** Renders the landing page of a hosted type (null for redirect types). `content` is read defensively. */
export function renderLanding(type: QrTypeId, content: unknown, ctx: LandingContext): LandingPage | null {
  const c = (content && typeof content === 'object' ? content : {}) as Record<string, unknown>;
  switch (type) {
    case 'vcard':
      return vcardPage(c, ctx);
    case 'pdf':
      return pdfPage(c, ctx);
    case 'menu':
      return menuPage(c, ctx);
    case 'links':
      return linksPage(c, ctx);
    case 'social':
      return socialPage(c, ctx);
    case 'appstore':
      return appStorePage(c, ctx);
    case 'images':
      return imagesPage(c, ctx);
    case 'video':
      return videoPage(c, ctx);
    case 'mp3':
      return mp3Page(c, ctx);
    case 'coupon':
      return couponPage(c, ctx);
    case 'event':
      return eventPage(c, ctx);
    case 'feedback':
      return feedbackPage(c, ctx);
    case 'text':
      return textPage(c);
    default:
      return null;
  }
}
