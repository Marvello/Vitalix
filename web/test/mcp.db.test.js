import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTestDb } from "./helpers/testDb.js";

const testDb = await createTestDb(import.meta.url);

describe("MCP endpoint", { skip: !testDb }, () => {
  let db, mcp, server, base, tokA, tokB;
  const rpc = (tok, method, params = {}, id = 1) => fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const call = async (tok, name, args = {}) => {
    const r = await rpc(tok, "tools/call", { name, arguments: args });
    assert.equal(r.status, 200);
    const body = await r.json();
    const c = body.result.content[0].text;
    return { isError: !!body.result.isError, text: c, data: body.result.isError ? null : JSON.parse(c) };
  };

  before(async () => {
    db = await import("../src/db.js");
    mcp = await import("../src/mcp.js");
    const { hashToken } = await import("../src/auth/tokens.js");
    const ids = [];
    for (const email of ["a@x.y", "b@x.y"]) {
      const { rows } = await db.query("INSERT INTO users (email, password_hash, timezone) VALUES ($1, 'x', 'Asia/Jakarta') RETURNING id", [email]);
      ids.push(rows[0].id);
    }
    await db.query("INSERT INTO health_days (user_id, day, steps) VALUES ($1, '2026-12-01', 1111), ($2, '2026-12-01', 2222)", ids);
    const { rows: [d] } = await db.query("SELECT id FROM health_days WHERE user_id = $1", [ids[0]]);
    await db.query(`INSERT INTO exercises (day_id, name, start_at, duration_minutes, detail)
      VALUES ($1, 'running', '2026-12-01T00:00:00Z', 30, '{"laps":[],"segments":[],"route":[{"lat":1},{"lat":2}]}')`, [d.id]);
    tokA = mcp.newApiToken();
    tokB = mcp.newApiToken();
    await db.query("INSERT INTO api_tokens (user_id, name, token_hash) VALUES ($1, 'a', $2), ($3, 'b', $4)",
      [ids[0], hashToken(tokA), ids[1], hashToken(tokB)]);
    const app = express();
    app.set("view engine", "ejs");
    app.set("views", path.join(path.dirname(fileURLToPath(import.meta.url)), "../views"));
    const { securityHeaders } = await import("../src/securityHeaders.js");
    const { accountRouter } = await import("../src/routes/account.js");
    app.use(securityHeaders()).use(cookieParser()).use(mcp.mcpRouter)
      .use(express.urlencoded({ extended: false })).use(accountRouter);
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server?.close());

  test("no, malformed or unknown token -> 401 with WWW-Authenticate", async () => {
    for (const tok of [null, "nope", mcp.newApiToken()]) {
      const r = await rpc(tok, "tools/list");
      assert.equal(r.status, 401);
      assert.match(r.headers.get("www-authenticate"), /^Bearer /);
    }
  });

  test("lists the read-only tools", async () => {
    const r = await rpc(tokA, "tools/list");
    const names = (await r.json()).result.tools.map((t) => t.name);
    assert.ok(names.includes("get_days") && names.includes("get_records"));
    assert.ok(!names.some((n) => /^(add|create|delete|update|set)_/.test(n)));
  });

  test("each token sees only its own user's data", async () => {
    const a = await call(tokA, "get_days", { from: "2026-12-01", to: "2026-12-01" });
    const b = await call(tokB, "get_days", { from: "2026-12-01", to: "2026-12-01" });
    assert.deepEqual(a.data.map((d) => d.steps), [1111]);
    assert.deepEqual(b.data.map((d) => d.steps), [2222]);
    assert.ok(!("user_id" in a.data[0]));
  });

  test("get_day strips the GPS route but keeps its point count", async () => {
    const { data } = await call(tokA, "get_day", { date: "2026-12-01" });
    assert.equal(data.exercises[0].route_points, 2);
    assert.ok(!("route" in data.exercises[0].detail));
  });

  test("every tool runs without a query error", async () => {
    const range = { from: "2026-11-25", to: "2026-12-01" };
    const calls = [["get_profile", {}], ["get_days", range], ["get_day", { date: "2026-12-01" }], ["get_summary", range],
      ["get_exercises", range], ["get_insights", range], ["get_journal", range],
      ["get_records", { from: "2026-11-30T00:00:00Z", to: "2026-12-02T00:00:00Z" }],
      ["get_records", { from: "2026-11-30T00:00:00Z", to: "2026-12-01T00:00:00Z", bucket: "raw", types: ["heartRate"] }]];
    for (const [name, args] of calls) {
      const r = await call(tokA, name, args);
      assert.ok(!r.isError, `${name}: ${r.text}`);
    }
    const d = await call(tokA, "get_digest", { kind: "week" });
    assert.match(d.text, /no week digest yet/);
    assert.equal((await call(tokA, "get_exercises", range)).data[0].route_points, 2);
  });

  test("ranges are capped", async () => {
    const r = await call(tokA, "get_days", { from: "2024-01-01", to: "2026-12-01" });
    assert.ok(r.isError);
    const rec = await call(tokA, "get_records", { from: "2026-11-01T00:00:00Z", to: "2026-11-10T00:00:00Z", bucket: "raw" });
    assert.ok(rec.isError);
  });

  test("revoked token and disabled user are refused", async () => {
    await db.query("UPDATE api_tokens SET revoked_at = now() WHERE name = 'b'");
    assert.equal((await rpc(tokB, "tools/list")).status, 401);
    await db.query("UPDATE api_tokens SET revoked_at = NULL WHERE name = 'b'");
    await db.query("UPDATE users SET disabled_at = now() WHERE email = 'b@x.y'");
    assert.equal((await rpc(tokB, "tools/list")).status, 401);
  });

  test("account page creates a working token, shows it once, and revokes it", async () => {
    const { signAccess } = await import("../src/auth/tokens.js");
    const { rows } = await db.query("INSERT INTO users (email, password_hash) VALUES ('c@x.y', 'x') RETURNING id");
    const auth = { Authorization: `Bearer ${signAccess({ id: rows[0].id, role: "user" })}` };
    const created = await fetch(`${base}/account/tokens`, { method: "POST", headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" }, body: "name=laptop" });
    assert.equal(created.status, 201);
    const tok = (await created.text()).match(/vx_[A-Za-z0-9_-]{43}/)[0];
    assert.equal((await rpc(tok, "tools/list")).status, 200);
    const page = await (await fetch(`${base}/account`, { headers: auth })).text();
    assert.ok(page.includes("laptop") && !page.includes(tok), "listed, plaintext not shown again");
    const { rows: [t] } = await db.query("SELECT id FROM api_tokens WHERE name = 'laptop'");
    const rev = await fetch(`${base}/account/tokens/${t.id}/revoke`, { method: "POST", headers: auth, redirect: "manual" });
    assert.equal(rev.status, 303);
    assert.equal((await rpc(tok, "tools/list")).status, 401);
  });

  test("revokeAllTokens (password reset) revokes MCP tokens", async () => {
    const store = await import("../src/auth/store.js");
    const { rows } = await db.query("SELECT id FROM users WHERE email = 'a@x.y'");
    await store.revokeAllTokens(rows[0].id);
    assert.equal((await rpc(tokA, "tools/list")).status, 401);
  });
});
