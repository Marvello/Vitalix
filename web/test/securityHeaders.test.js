import { test } from "node:test";
import assert from "node:assert/strict";
import ejs from "ejs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { securityHeaders } from "../src/securityHeaders.js";

const views = path.join(path.dirname(fileURLToPath(import.meta.url)), "../views");

function run(opts) {
  const res = { locals: {}, headers: {}, set(h) { Object.assign(this.headers, h); } };
  securityHeaders(opts)({}, res, () => {});
  return res;
}

test("each request gets a fresh nonce that the CSP allows, framing denied", () => {
  const a = run(), b = run();
  assert.notEqual(a.locals.cspNonce, b.locals.cspNonce);
  const policy = a.headers["Content-Security-Policy"];
  assert.match(policy, new RegExp(`script-src 'nonce-${a.locals.cspNonce.replace(/[+/=]/g, "\\$&")}'`));
  assert.match(policy, /frame-ancestors 'none'/);
  assert.doesNotMatch(policy, /script-src[^;]*unsafe-inline/);
  assert.equal(a.headers["X-Content-Type-Options"], "nosniff");
  assert.match(run({ isProd: true }).headers["Content-Security-Policy"], /upgrade-insecure-requests/);
});

test("views: every inline <script> carries the nonce and no inline on*= handler remains", () => {
  for (const f of readdirSync(views, { recursive: true }).filter((f) => f.endsWith(".ejs"))) {
    const src = readFileSync(path.join(views, f), "utf8");
    for (const tag of src.match(/<script\b(?:[^>"]|"[^"]*")*>/g) ?? [])
      assert.match(tag, /nonce="<%= cspNonce %>"/, `${f}: ${tag}`);
    assert.doesNotMatch(src, /\son[a-z]+\s*=\s*["']/i, `${f} has an inline event handler`);
  }
});

test("rendered script tag gets the nonce value", async () => {
  const html = await ejs.render('<script nonce="<%= cspNonce %>">x()</script>', { cspNonce: "abc" });
  assert.equal(html, '<script nonce="abc">x()</script>');
});
