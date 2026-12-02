# KeptCodes redirect service

This is the code behind **go.keptcodes.com**. When someone scans a [KeptCodes](https://keptcodes.com)
dynamic QR code, this small Cloudflare Worker sends them on to the code's destination.

We publish it so anyone can check the promise in our
[terms](https://keptcodes.com/terms#promise): **if a customer stops paying, every code they made
keeps working, pointed at its last destination, with no ads and no "expired" page.**

## You scanned a code from a cancelled plan

If a QR code on keptcodes.com brought you here: that code belongs to our demo account, whose paid
plan has been cancelled. It still works, which is the whole point. The live status (plan
cancelled, code still redirecting) is shown next to the code on
[keptcodes.com/pricing](https://keptcodes.com/pricing).

## How to check the promise in this code

- A scan reads **one record** from Workers KV: `{ "u": "<destination>", "s": "<status>" }`
  (`RedirectRecord` in [src/shared.ts](src/shared.ts)).
- The status has exactly three values: `a` (active: send the visitor on), `d` (turned off for
  abuse) and `b` (blocked while we review a safety concern). **There is no status for unpaid,
  expired or trial.** See `handle()` in [src/index.ts](src/index.ts).
- The Worker never reads billing data, never calls a payment provider, and never shows ads. Apart
  from that one KV read, it only adds one to a daily scan count, after the visitor has already been
  sent on (and a failure there is ignored).
- Billing runs in a separate Worker (the website), which doesn't touch the redirect table when a
  plan ends. That part isn't published here. Our [terms](https://keptcodes.com/terms#promise)
  (section 5) are the binding commitment, and our private test suite cancels a subscription and
  checks that the codes still redirect.
- If we ever shut down, the terms ([section 6](https://keptcodes.com/terms#shutdown)) commit us
  to at least 90 days' notice, codes working throughout, and a full export.

## Privacy

The redirect service never stores or logs a scanner's IP address or browser details. Request
logging is off (`observability: false` in [wrangler.jsonc](wrangler.jsonc)). The only things kept
are a daily count per code, a two-letter country and a rough device type (iPhone/iPad, Android,
computer, other).

## About this copy

- It's generated from our private repository (commit `aaca867`) by a script that copies the
  redirect Worker and its shared helpers. Only the import paths differ, and the test helper
  creates just the scan-count table.
- An honest limit: from outside, you can't prove this exact code is what's running on
  go.keptcodes.com. The terms are the commitment; this repo lets you see how it's kept, and we
  update it whenever the redirect service changes.

## Run the tests

```
npm install
npm test
```

The tests run the Worker against a local Cloudflare runtime (Miniflare via `wrangler`): real KV
and a real SQLite database, no network.

## License

MIT. See [LICENSE](LICENSE).
