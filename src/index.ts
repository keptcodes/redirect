/**
 * KeptCodes redirect service: go.keptcodes.com/<id> → the code's destination.
 *
 * This Worker is deliberately tiny and separate from the website. It reads
 * only Workers KV, so a scan keeps working even if the site, the dashboard,
 * sign-in, Stripe or the database is down. Scan counting happens after the
 * response is sent, and any failure there is ignored.
 *
 * Privacy: we never store or log the scanner's IP address or user agent. The
 * only things kept are a daily count per code, a two-letter country, and a
 * rough device type (iPhone/iPad, Android, computer, other).
 */
import {
  APP_ORIGIN,
  CANARY_ID,
  classifyDevice,
  decodeRecord,
  normalizeCountry,
  normalizeId,
  utcDay,
  type RedirectRecord,
} from './shared';

export interface Env {
  CODES: KVNamespace;
  /** Optional: scan counting only. Redirects never depend on it. */
  DB?: D1Database;
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handle(request, env, ctx, Date.now());
  },
} satisfies ExportedHandler<Env>;

export async function handle(request: Request, env: Env, ctx: ExecutionContext, now: number): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const url = new URL(request.url);
  let path = url.pathname.slice(1);
  if (path === '') return redirect(APP_ORIGIN + '/', 302);
  if (path === 'robots.txt') {
    return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (path === 'favicon.ico') return new Response(null, { status: 404 });

  // go.keptcodes.com/ABC234+ shows where a code goes, with a report link.
  const wantsInfo = path.endsWith('+') || path.endsWith('%2B');
  if (wantsInfo) path = path.replace(/(\+|%2B)$/, '');

  const id = normalizeId(path);
  if (!id) return page(404, 'Code not found', notFoundBody(null));

  let record: RedirectRecord | null;
  try {
    record = decodeRecord(await env.CODES.get(id, { cacheTtl: 60 }));
  } catch {
    return page(503, 'Try again', '<p>We couldn’t look up this code just now. Please scan it again in a moment.</p>', { 'Retry-After': '5' });
  }
  if (!record) return page(404, 'Code not found', notFoundBody(id));
  if (wantsInfo) return infoPage(id, record);
  if (record.s === 'd') return page(410, 'Code turned off', disabledBody(id));
  if (record.s === 'b') return page(410, 'Code turned off', blockedBody(id));

  const location = safeLocation(record.u);
  if (!location) return page(404, 'Code not found', notFoundBody(id));

  if (request.method === 'GET' && id !== CANARY_ID && env.DB) {
    const device = classifyDevice(request.headers.get('User-Agent'));
    if (device !== 'bot') {
      const country = normalizeCountry((request as Request & { cf?: { country?: unknown } }).cf?.country);
      ctx.waitUntil(countScan(env.DB, id, utcDay(now), country, device).catch(() => undefined));
    }
  }
  return redirect(location, 302);
}

/** Percent-encode anything a header can't carry (e.g. accented paths, IDN hosts). */
function safeLocation(u: string): string | null {
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function redirect(location: string, status: 301 | 302): Response {
  // 302 + no-store: browsers must not remember the destination, so an edit
  // takes effect for everyone and every scan is counted.
  return new Response(null, { status, headers: { Location: location, 'Cache-Control': 'private, no-store' } });
}

export async function countScan(db: D1Database, id: string, day: string, country: string, device: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO scans_daily (code_id, day, country, device, count) VALUES (?1, ?2, ?3, ?4, 1)
       ON CONFLICT (code_id, day, country, device) DO UPDATE SET count = count + 1`,
    )
    .bind(id, day, country, device)
    .run();
}

// ---------------------------------------------------------------------------
// Small HTML pages (inline CSS only; nothing loaded from elsewhere)
// ---------------------------------------------------------------------------

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const reportLink = (id: string) => `${APP_ORIGIN}/report?code=${encodeURIComponent(id)}`;

function notFoundBody(id: string | null): string {
  return `<p>${id ? `There’s no QR code with the ID <strong>${esc(id)}</strong>.` : 'That isn’t a valid code.'}
  If you scanned a printed code, the link may have been mistyped or damaged.</p>
  <p><a href="${APP_ORIGIN}/">Go to KeptCodes</a></p>`;
}

function disabledBody(id: string): string {
  return `<p>This QR code has been turned off by KeptCodes because it was used in a way our terms don’t allow.</p>
  <p>If you think this is a mistake, contact <a href="mailto:hello@keptcodes.com">hello@keptcodes.com</a> and mention code <strong>${esc(id)}</strong>.</p>`;
}

function blockedBody(id: string): string {
  return `<p>This QR code is turned off while KeptCodes reviews a safety concern about where it points.</p>
  <p>Don’t enter passwords or payment details on a page you reached from a code you don’t trust.</p>
  <p>Questions: <a href="mailto:hello@keptcodes.com">hello@keptcodes.com</a> (code <strong>${esc(id)}</strong>).</p>`;
}

function infoPage(id: string, record: RedirectRecord): Response {
  const state =
    record.s === 'a'
      ? `<p>This code currently sends people to:</p><p class="dest">${esc(record.u)}</p>
         <p>That address is set by the code’s owner and can change. Check it before entering personal or payment details.</p>`
      : `<p>This code is currently turned off.</p>`;
  return page(
    200,
    `Where does code ${id} go?`,
    `${state}
     <p><a class="btn" href="${reportLink(id)}">Report this code</a></p>
     <p class="small">Dynamic QR code by <a href="${APP_ORIGIN}/">KeptCodes</a>. Code ID: ${esc(id)}</p>`,
  );
}

function page(status: number, title: string, body: string, extraHeaders: Record<string, string> = {}): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · KeptCodes</title>
<style>body{font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#16202e;background:#fbfaf7;margin:0;padding:2rem 1.25rem;line-height:1.55}
main{max-width:34rem;margin:0 auto;background:#fff;border:1px solid #d9dee5;border-radius:12px;padding:1.5rem}
h1{font-size:1.4rem;margin:0 0 1rem}a{color:#0f6b5f}.dest{word-break:break-all;font-weight:600;background:#eef1f4;padding:.6rem .8rem;border-radius:8px}
.btn{display:inline-block;background:#0f6b5f;color:#fff;padding:.55rem 1rem;border-radius:8px;text-decoration:none;font-weight:600}.small{font-size:.85rem;color:#475569}</style>
</head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': PAGE_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    },
  });
}
