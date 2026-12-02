/**
 * Logic shared by the redirect Worker and the site/API Worker.
 * Keep this small and dependency-free: the redirect Worker must stay tiny.
 */

export const APP_ORIGIN = 'https://keptcodes.com';
export const SHORT_HOST = 'go.keptcodes.com';
export const SHORT_ORIGIN = `https://${SHORT_HOST}`;
/** Hostnames that belong to us. A dynamic code may never point back at them (no loops). */
export const OWN_HOSTS = ['keptcodes.com', 'www.keptcodes.com', SHORT_HOST];

// ---------------------------------------------------------------------------
// Short IDs
// ---------------------------------------------------------------------------

/**
 * Uppercase letters and digits minus look-alikes (0/O, 1/I/L), so a short link
 * printed under a code can be typed by hand. 31 symbols ^ 6 ≈ 887 million IDs.
 */
export const ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const ID_LENGTH = 6;

/** Reserved keys in the redirect table that customers can never get. */
export const CANARY_ID = 'UPTIME';

export function generateId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  // Rejection sampling keeps every symbol equally likely.
  const out: string[] = [];
  const max = 256 - (256 % ID_ALPHABET.length);
  while (out.length < ID_LENGTH) {
    for (const b of random(ID_LENGTH * 2)) {
      if (b < max) out.push(ID_ALPHABET[b % ID_ALPHABET.length]!);
      if (out.length === ID_LENGTH) break;
    }
  }
  return out.join('');
}

/** Normalize a path segment to a lookup key: uppercase, no trailing slash. Returns null if it can't be an ID. */
export function normalizeId(raw: string): string | null {
  const id = raw.trim().replace(/\/+$/, '').toUpperCase();
  if (!/^[A-Z0-9]{4,16}$/.test(id)) return null;
  return id;
}

export function shortUrl(id: string): string {
  return `${SHORT_ORIGIN}/${id}`;
}

// ---------------------------------------------------------------------------
// The redirect table (Workers KV). One small JSON value per code.
// ---------------------------------------------------------------------------

/** a = active (redirects), d = disabled by an admin, b = blocked as unsafe. */
export type RedirectStatus = 'a' | 'd' | 'b';
export interface RedirectRecord {
  /** Destination URL */
  u: string;
  s: RedirectStatus;
}

export function encodeRecord(r: RedirectRecord): string {
  return JSON.stringify({ u: r.u, s: r.s });
}

export function decodeRecord(raw: string | null): RedirectRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<RedirectRecord>;
    if (typeof v.u !== 'string' || (v.s !== 'a' && v.s !== 'd' && v.s !== 'b')) return null;
    return { u: v.u, s: v.s };
  } catch {
    return null;
  }
}

export type CodeStatus = 'active' | 'disabled' | 'blocked';
export const STATUS_TO_RECORD: Record<CodeStatus, RedirectStatus> = { active: 'a', disabled: 'd', blocked: 'b' };

// ---------------------------------------------------------------------------
// Scan stats: rough device type from the User-Agent. Nothing else is kept.
// ---------------------------------------------------------------------------

export type Device = 'ios' | 'android' | 'desktop' | 'other' | 'bot';

export function classifyDevice(userAgent: string | null): Device {
  const ua = userAgent ?? '';
  if (!ua) return 'other';
  if (/bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|uptimerobot|checkly|monitor|curl|wget|python|httpclient|okhttp|go-http/i.test(ua)) {
    return 'bot';
  }
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows|Macintosh|Mac OS X|CrOS|Linux|X11/i.test(ua)) return 'desktop';
  return 'other';
}

/** Two-letter country from Cloudflare's request.cf.country, or XX when unknown. */
export function normalizeCountry(country: unknown): string {
  return typeof country === 'string' && /^[A-Z0-9]{2}$/.test(country) ? country : 'XX';
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Destination rules applied before any malicious-link lookup.
// ---------------------------------------------------------------------------

/** Link shorteners and other redirectors hide the real destination from our checks. */
export const BLOCKED_REDIRECTOR_HOSTS = [
  'bit.ly', 'bitly.com', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'rebrand.ly',
  'cutt.ly', 'shorturl.at', 'tiny.cc', 'rb.gy', 'bit.do', 's.id', 't.ly', 'short.io', 'v.gd', 'qrco.de',
  'l.ead.me', 'lnkd.in', 'shorturl.com', 'tr.ee', 'x.gd', 'urlz.fr', 'clck.ru', 'adf.ly', 'shorte.st',
];

export type DestinationCheck = { ok: true; url: string } | { ok: false; reason: string };

export function checkDestinationRules(raw: string): DestinationCheck {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: 'Enter a web address.' };
  if (trimmed.length > 2000) return { ok: false, reason: 'That web address is too long.' };
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, reason: 'That doesn’t look like a web address.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'Dynamic codes can only point to web pages (http or https).' };
  }
  if (url.username || url.password) return { ok: false, reason: 'Web addresses with a username or password aren’t allowed.' };
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.')) return { ok: false, reason: 'Include the full domain, for example example.com.' };
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) {
    return { ok: false, reason: 'Use a domain name, not an IP address.' };
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return { ok: false, reason: 'That address isn’t reachable on the public internet.' };
  }
  if (OWN_HOSTS.includes(host)) return { ok: false, reason: 'A dynamic code can’t point to another KeptCodes link.' };
  if (BLOCKED_REDIRECTOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    return { ok: false, reason: 'Link shorteners aren’t allowed. Use the final web address instead.' };
  }
  return { ok: true, url: candidate };
}
