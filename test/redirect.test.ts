import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CANARY_ID, encodeRecord } from '../src/shared';
import { handle, type Env } from '../src/index';
import {
  ANDROID_UA,
  clearKv,
  DESKTOP_UA,
  IPHONE_UA,
  resetDatabase,
  startPlatform,
  testContext,
  withCf,
} from './platform';

let platform: Awaited<ReturnType<typeof startPlatform>>;
let env: Env;
const NOW = Date.UTC(2026, 11, 1, 15, 0, 0);

beforeAll(async () => {
  platform = await startPlatform();
  env = { CODES: platform.env.CODES, DB: platform.env.DB };
});
afterAll(async () => platform?.dispose());
beforeEach(async () => {
  await resetDatabase(platform.env.DB);
  await clearKv(platform.env.CODES);
  await env.CODES.put('ABC234', encodeRecord({ u: 'https://example.com/menu?table=4', s: 'a' }));
  await env.CODES.put('DIS234', encodeRecord({ u: 'https://example.com/x', s: 'd' }));
  await env.CODES.put('BLK234', encodeRecord({ u: 'https://bad.example/phish', s: 'b' }));
  await env.CODES.put('UNI234', encodeRecord({ u: 'https://example.com/café/menü', s: 'a' }));
  await env.CODES.put(CANARY_ID, encodeRecord({ u: 'https://keptcodes.com/?ref=uptime', s: 'a' }));
});

async function scan(path: string, opts: { ua?: string; country?: string; method?: string; envOverride?: Env } = {}) {
  const { ctx, settle } = testContext();
  const req = withCf(
    new Request(`https://go.keptcodes.com${path}`, {
      method: opts.method ?? 'GET',
      headers: opts.ua ? { 'User-Agent': opts.ua } : {},
    }),
    { country: opts.country ?? 'US' },
  );
  const res = await handle(req, opts.envOverride ?? env, ctx, NOW);
  await settle();
  return res;
}

const scanRows = () =>
  platform.env.DB.prepare('SELECT code_id, day, country, device, count FROM scans_daily ORDER BY country, device').all();

describe('redirects', () => {
  it('sends an active code to its destination with a 302 that browsers must not cache', async () => {
    const res = await scan('/ABC234', { ua: IPHONE_UA });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://example.com/menu?table=4');
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });

  it('is case-insensitive and ignores a trailing slash', async () => {
    expect((await scan('/abc234/')).headers.get('Location')).toBe('https://example.com/menu?table=4');
  });

  it('percent-encodes non-ASCII destinations so the header is valid', async () => {
    const res = await scan('/UNI234');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://example.com/caf%C3%A9/men%C3%BC');
  });

  it('shows a 404 page for unknown and malformed codes', async () => {
    expect((await scan('/ZZZ999')).status).toBe(404);
    expect((await scan('/not-a-code!')).status).toBe(404);
  });

  it('shows a turned-off page for disabled and blocked codes, without the destination', async () => {
    const d = await scan('/DIS234');
    expect(d.status).toBe(410);
    expect(await d.text()).not.toContain('example.com/x');
    const b = await scan('/BLK234');
    expect(b.status).toBe(410);
    expect(await b.text()).not.toContain('bad.example');
  });

  it('"+" shows where a code goes, with a report link, instead of redirecting', async () => {
    const res = await scan('/ABC234+');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('https://example.com/menu?table=4');
    expect(html).toContain('https://keptcodes.com/report?code=ABC234');
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
  });

  it('escapes destinations shown on the info page', async () => {
    await env.CODES.put('XSS234', encodeRecord({ u: 'https://example.com/"><script>alert(1)</script>', s: 'a' }));
    const html = await (await scan('/XSS234+')).text();
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('root goes to the website, robots are told not to index short links, other methods are refused', async () => {
    expect((await scan('/')).headers.get('Location')).toBe('https://keptcodes.com/');
    expect(await (await scan('/robots.txt')).text()).toContain('Disallow: /');
    expect((await scan('/ABC234', { method: 'POST' })).status).toBe(405);
  });
});

describe('scan counting', () => {
  it('counts by day, country and device only', async () => {
    await scan('/ABC234', { ua: IPHONE_UA, country: 'US' });
    await scan('/ABC234', { ua: IPHONE_UA, country: 'US' });
    await scan('/ABC234', { ua: ANDROID_UA, country: 'CA' });
    await scan('/ABC234', { ua: DESKTOP_UA, country: 'US' });
    const rows = (await scanRows()).results;
    expect(rows).toEqual([
      { code_id: 'ABC234', day: '2026-12-01', country: 'CA', device: 'android', count: 1 },
      { code_id: 'ABC234', day: '2026-12-01', country: 'US', device: 'desktop', count: 1 },
      { code_id: 'ABC234', day: '2026-12-01', country: 'US', device: 'ios', count: 2 },
    ]);
  });

  it('stores no IP address, user agent or other personal data anywhere', async () => {
    await scan('/ABC234', { ua: IPHONE_UA, country: 'US' });
    const cols = await platform.env.DB.prepare('PRAGMA table_info(scans_daily)').all<{ name: string }>();
    expect(cols.results.map((c) => c.name).sort()).toEqual(['code_id', 'count', 'country', 'day', 'device']);
    const dump = JSON.stringify((await scanRows()).results);
    expect(dump).not.toContain('iPhone');
    expect(dump).not.toContain('Mozilla');
  });

  it('does not count bots, monitors, HEAD requests, the uptime canary, or blocked codes', async () => {
    await scan('/ABC234', { ua: 'UptimeRobot/2.0' });
    await scan('/ABC234', { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' });
    await scan('/ABC234', { ua: IPHONE_UA, method: 'HEAD' });
    await scan(`/${CANARY_ID}`, { ua: IPHONE_UA });
    await scan('/BLK234', { ua: IPHONE_UA });
    expect((await scanRows()).results).toEqual([]);
  });

  it('keeps redirecting when the database is down', async () => {
    const brokenDb = {
      prepare: () => {
        throw new Error('D1 unavailable');
      },
    } as unknown as D1Database;
    const res = await scan('/ABC234', { ua: IPHONE_UA, envOverride: { CODES: env.CODES, DB: brokenDb } });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://example.com/menu?table=4');
  });

  it('keeps redirecting with no database binding at all', async () => {
    const res = await scan('/ABC234', { envOverride: { CODES: env.CODES } });
    expect(res.status).toBe(302);
  });
});

describe('when KV itself fails', () => {
  it('returns a retryable 503 page rather than crashing', async () => {
    const brokenKv = { get: () => Promise.reject(new Error('KV down')) } as unknown as KVNamespace;
    const res = await scan('/ABC234', { envOverride: { CODES: brokenKv } });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
  });
});
