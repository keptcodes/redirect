/**
 * Real Cloudflare bindings for tests: wrangler's getPlatformProxy runs a local
 * workerd/Miniflare instance that provides genuine D1 (SQLite), KV and R2.
 * Our Worker code then runs in Node against them.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getPlatformProxy } from 'wrangler';

export interface TestBindings {
  DB: D1Database;
  CODES: KVNamespace;
}

const configPath = fileURLToPath(new URL('./wrangler.test.jsonc', import.meta.url));
const schemaPath = fileURLToPath(new URL('./schema.sql', import.meta.url));

export async function startPlatform() {
  const proxy = await getPlatformProxy<TestBindings>({ configPath, persist: false, remoteBindings: false });
  return proxy;
}

/** Drop all tables and re-run every migration, for a clean database per test. */
export async function resetDatabase(db: D1Database): Promise<void> {
  const tables = await db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
    .all<{ name: string }>();
  // Drop tables that reference others first (foreign keys are enforced in D1).
  const pending = tables.results.map((t) => t.name);
  for (let pass = 0; pending.length && pass < 10; pass++) {
    for (const name of [...pending]) {
      try {
        await db.exec(`DROP TABLE IF EXISTS "${name}"`);
        pending.splice(pending.indexOf(name), 1);
      } catch {
        // still referenced; retry on the next pass
      }
    }
  }
  const sql = readFileSync(schemaPath, 'utf8');
  const statements = sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.replace(/--.*$/gm, '').trim())
    .filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
}

export async function clearKv(kv: KVNamespace): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await kv.list({ cursor });
    await Promise.all(page.keys.map((k) => kv.delete(k.name)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

/** An ExecutionContext whose waitUntil promises can be awaited by the test. */
export function testContext() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException: () => undefined,
    props: {},
  } as unknown as ExecutionContext;
  return { ctx, settle: () => Promise.allSettled(pending) };
}

/** Attach Cloudflare's request.cf fields (Node's Request has no cf). */
export function withCf(request: Request, cf: Record<string, unknown>): Request {
  Object.defineProperty(request, 'cf', { value: cf });
  return request;
}

export const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1';
export const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0 Mobile Safari/537.36';
export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0 Safari/537.36';
