import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgres://x";
process.env.JWT_SECRET ??= "test-secret";
// Nothing listens on port 1: discovery fails at once.
process.env.OIDC_ISSUER = "https://127.0.0.1:1/application/o/vitalix/";
process.env.OIDC_CLIENT_ID = "vitalix";
process.env.OIDC_CLIENT_SECRET = "s";
process.env.OIDC_REDIRECT_URI = "https://vitalix.example/auth/oidc/callback";
const { warmOidc } = await import("../src/auth/oidc.js");

test("warm-up never throws when the IdP is down, and doesn't cache the failure", async () => {
  const warnings = [];
  const log = { warn: (m) => warnings.push(m) };
  assert.equal(await warmOidc(log), undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /warm-up failed/);
  await warmOidc(log); // a cached failure would skip the fetch; a retry fails and warns again
  assert.equal(warnings.length, 2);
});
