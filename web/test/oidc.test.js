import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgres://x";
process.env.JWT_SECRET ??= "test-secret";
const { matchUser, signFlow, readFlow } = await import("../src/auth/oidc.js");

const ISS = "https://auth.example/application/o/vitalix/";
// Fake store: users keyed by email, each may carry an oidc_subject.
function fakeStore() {
  const users = [
    { id: 1, email: "owner@example.com", role: "admin", disabled_at: null, oidc_subject: null },
    { id: 2, email: "gone@example.com", role: "user", disabled_at: "2026-10-01", oidc_subject: null },
    { id: 3, email: "bound@example.com", role: "user", disabled_at: null, oidc_subject: `${ISS}#sub-3` },
  ];
  return {
    users,
    findUserByOidcSubject: async (s) => users.find((u) => u.oidc_subject === s) ?? null,
    findUserByEmail: async (e) => users.find((u) => u.email === e) ?? null,
    bindOidcSubject: async (id, s) => {
      const u = users.find((x) => x.id === id && x.oidc_subject === null);
      if (u) u.oidc_subject = s;
      return Boolean(u);
    },
  };
}
const claims = (sub, email, extra = {}) => ({ iss: ISS, sub, email, email_verified: true, ...extra });

test("first login: verified email of an enabled user signs in and binds (iss, sub)", async () => {
  const store = fakeStore();
  const { user } = await matchUser(claims("sub-1", " Owner@Example.com "), store);
  assert.equal(user.id, 1);
  assert.equal(store.users[0].oidc_subject, `${ISS}#sub-1`);
});

test("bound user is found by subject even after the IdP email changes", async () => {
  const { user } = await matchUser(claims("sub-3", "renamed@example.com", { email_verified: false }), fakeStore());
  assert.equal(user.id, 3);
});

test("an IdP user who sets their email to a bound account's email is refused", async () => {
  const store = fakeStore();
  const { error } = await matchUser(claims("attacker", "bound@example.com"), store);
  assert.match(error, /linked to a different Authentik user/);
  assert.equal(store.users[2].oidc_subject, `${ISS}#sub-3`);
});

test("SSO never creates accounts: unknown email is refused", async () => {
  assert.match((await matchUser(claims("new", "new@example.com"), fakeStore())).error, /No Vitalix account/);
});

test("disabled accounts, missing subject and unverified/missing emails are refused", async () => {
  assert.equal((await matchUser(claims("sub-2", "gone@example.com"), fakeStore())).error, "Account disabled.");
  for (const c of [claims("x", "owner@example.com", { email_verified: false }), claims("x", undefined), { iss: ISS, sub: "x" }])
    assert.match((await matchUser(c, fakeStore())).error, /verified email/);
  for (const c of [undefined, { email: "owner@example.com", email_verified: true }, claims("", "owner@example.com")])
    assert.match((await matchUser(c, fakeStore())).error, /subject/);
});

test("flow cookie round-trips and rejects tampering or garbage", () => {
  const flow = { verifier: "v", state: "s", nonce: "n" };
  const raw = signFlow(flow);
  assert.deepEqual(Object.fromEntries(Object.entries(readFlow(raw)).filter(([k]) => k in flow)), flow);
  assert.equal(readFlow(raw.slice(0, -2) + "xx"), null);
  assert.equal(readFlow(undefined), null);
  assert.equal(readFlow("not-a-jwt"), null);
});
