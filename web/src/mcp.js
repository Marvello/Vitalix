// Read-only MCP endpoint (/mcp) so an AI client (Claude Code, OpenCode, …) can read the
// token owner's health data. Stateless Streamable HTTP: one McpServer per request.
// Auth is a personal access token (vx_…, sha256 in api_tokens), never the session cookie.
import crypto from "node:crypto";
import express, { Router } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { query } from "./db.js";
import { hashToken } from "./auth/tokens.js";
import { rateLimit } from "./rateLimit.js";
import { summary, coverage, exerciseBreakdown, availableMetrics, dayReadings } from "./stats.js";
import { buildRecordsQuery, shapeBucketRow, RAW_LIMIT } from "./records.js";
import { readinessForDay } from "./readiness.js";
import { todayIn, shiftDay, validZone } from "./ai/recommendations.js";
import { DIGEST_KINDS } from "./ai/digest.js";

const TOKEN_RE = /^vx_[A-Za-z0-9_-]{43}$/;

/** New plaintext token; store only hashToken(token). */
export const newApiToken = () => "vx_" + crypto.randomBytes(32).toString("base64url");

/** Bearer header -> { id, timezone, tokenId } of an enabled user, or null. */
export async function authenticateToken(header) {
  const raw = (header || "").startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!TOKEN_RE.test(raw)) return null;
  const { rows } = await query(
    `SELECT t.id AS token_id, t.last_used_at, u.id, u.timezone
       FROM api_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND u.disabled_at IS NULL`,
    [hashToken(raw)],
  );
  const r = rows[0];
  if (!r) return null;
  // Write last_used_at at most once a minute, not on every tool call.
  if (!r.last_used_at || Date.now() - Date.parse(r.last_used_at) > 60_000) {
    query("UPDATE api_tokens SET last_used_at = now() WHERE id = $1", [r.token_id]).catch(() => {});
  }
  return { id: Number(r.id), timezone: validZone(r.timezone), tokenId: Number(r.token_id) };
}

// ── TOOLS ──

// GPS routes can be thousands of points: send the count, not the points.
const EXERCISE_COLS = `e.name, e.start_at, e.duration_minutes, e.detail - 'route' AS detail,
  CASE WHEN jsonb_typeof(e.detail->'route') = 'array' THEN jsonb_array_length(e.detail->'route') END AS route_points`;

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const MAX_DAYS = 366;
// Records spans per bucket: minute/raw readings get big fast.
const MAX_RECORD_DAYS = { raw: 2, minute: 2, hour: 31, day: 366, week: 366 };
const spanDays = (from, to) => (Date.parse(to) - Date.parse(from)) / 864e5;

const ok = (data) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const fail = (message) => ({ content: [{ type: "text", text: message }], isError: true });

/** Resolve an inclusive day range (defaults: last 7 days in the user's zone), or an error string. */
function dayRange(user, { from, to }) {
  const end = to ?? todayIn(user.timezone);
  const start = from ?? shiftDay(end, -6);
  if (start > end) return { error: "from must be on or before to" };
  if (spanDays(start, end) > MAX_DAYS) return { error: `range is limited to ${MAX_DAYS} days` };
  return { from: start, to: end };
}

const rangeArgs = {
  from: DAY.optional().describe("First day, inclusive (default: 6 days before `to`)"),
  to: DAY.optional().describe("Last day, inclusive (default: today in the user's time zone)"),
};

// Wraps a handler: unexpected errors are logged, the client only sees a generic message.
const run = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (err) {
    console.error("[mcp] tool failed:", err.message);
    return fail("query failed");
  }
};

export function buildMcpServer(user) {
  const server = new McpServer({ name: "vitalix", version: "1.0.0" });
  const uid = user.id;
  const withRange = (fn) => run(async (a) => {
    const r = dayRange(user, a);
    return r.error ? fail(r.error) : fn(r, a);
  });

  server.registerTool("get_profile", {
    description: "The user's time zone, today's date there, and which band metrics (heart rate, SpO2, HRV, …) have data in the last 90 days. Call first to orient.",
    inputSchema: {},
  }, run(async () => {
    const today = todayIn(user.timezone);
    return ok({ timezone: user.timezone, today, metrics: await availableMetrics(uid, shiftDay(today, -90), today) });
  }));

  server.registerTool("get_days", {
    description: "Per-day totals (steps, distance, calories, sleep stages in minutes, resting HR, weight, body fat, VO2 max, hydration, …) for a day range, newest first. Max 366 days. Only days with data appear.",
    inputSchema: rangeArgs,
  }, withRange(async ({ from, to }) => {
    const { rows } = await query(
      "SELECT * FROM health_days WHERE user_id = $1 AND day BETWEEN $2 AND $3 ORDER BY day DESC", [uid, from, to]);
    return ok(rows.map(({ id, user_id, ...d }) => d));
  }));

  server.registerTool("get_day", {
    description: "One day in detail: daily totals, min/max/avg of band metrics, exercise sessions, readiness score and the individual readings.",
    inputSchema: { date: DAY.describe("Day (YYYY-MM-DD)") },
  }, run(async ({ date }) => {
    const { rows } = await query("SELECT * FROM health_days WHERE user_id = $1 AND day = $2", [uid, date]);
    if (!rows[0]) return fail(`no data for ${date}`);
    const { id, user_id, ...day } = rows[0];
    const [aggregates, exercises, readings, readiness] = await Promise.all([
      query("SELECT metric, min, max, avg FROM day_aggregates WHERE day_id = $1", [id]),
      query(`SELECT ${EXERCISE_COLS} FROM exercises e WHERE e.day_id = $1 ORDER BY e.start_at`, [id]),
      dayReadings(uid, date, user.timezone, { limit: 500 }),
      readinessForDay(uid, date),
    ]);
    return ok({ ...day, aggregates: aggregates.rows, exercises: exercises.rows, readiness,
      readings: readings.map(({ source, meta, ...r }) => r) });
  }));

  server.registerTool("get_summary", {
    description: "Totals and averages over a day range: steps, distance, calories, average sleep and resting HR, workouts by type, and how many days have each metric. Max 366 days.",
    inputSchema: rangeArgs,
  }, withRange(async ({ from, to }) => {
    const [totals, workouts, days_with_data] = await Promise.all([
      summary(uid, from, to, user.timezone), exerciseBreakdown(uid, from, to), coverage(uid, from, to)]);
    return ok({ from, to, totals, workouts, days_with_data });
  }));

  server.registerTool("get_exercises", {
    description: "Every exercise session in a day range (type, start, duration, laps/segments when recorded; GPS route as a point count), newest first. Max 366 days.",
    inputSchema: rangeArgs,
  }, withRange(async ({ from, to }) => {
    const { rows } = await query(
      `SELECT hd.day, ${EXERCISE_COLS}
         FROM exercises e JOIN health_days hd ON hd.id = e.day_id
        WHERE hd.user_id = $1 AND hd.day BETWEEN $2 AND $3 ORDER BY e.start_at DESC`, [uid, from, to]);
    return ok(rows);
  }));

  server.registerTool("get_records", {
    description: "Raw readings (heartRate, spo2, hrv, respiratoryRate, sleepStage, steps, …), raw or bucketed to minute/hour/day/week in the user's zone. Max span: raw/minute 2 days, hour 31, day/week 366. Raw is capped at 5000 rows.",
    inputSchema: {
      from: z.string().datetime({ offset: true }).describe("Start instant, inclusive (ISO 8601, e.g. 2026-12-01T00:00:00+07:00)"),
      to: z.string().datetime({ offset: true }).describe("End instant, exclusive"),
      bucket: z.enum(["raw", "minute", "hour", "day", "week"]).default("hour"),
      types: z.array(z.string().max(40)).max(20).optional().describe("Record types to include (default: all)"),
    },
  }, run(async ({ from, to, bucket, types }) => {
    if (!(Date.parse(from) < Date.parse(to))) return fail("from must be before to");
    if (spanDays(from, to) > MAX_RECORD_DAYS[bucket]) return fail(`bucket ${bucket} is limited to ${MAX_RECORD_DAYS[bucket]} days`);
    const q = buildRecordsQuery({ userId: uid, from, to, types, bucket, tz: user.timezone });
    const { rows } = await query(q.text, q.values);
    return ok(bucket === "raw" ? { bucket, rows, truncated: rows.length === RAW_LIMIT } : { bucket, rows: rows.map(shapeBucketRow) });
  }));

  server.registerTool("get_insights", {
    description: "Vitalix's stored AI daily recommendations (one per day, with the user's thumbs feedback: 1 up, -1 down), newest first. Max 366 days.",
    inputSchema: rangeArgs,
  }, withRange(async ({ from, to }) => {
    const { rows } = await query(
      `SELECT day::text AS day, recommendation_text AS text, feedback FROM ai_recommendations
        WHERE user_id = $1 AND day BETWEEN $2 AND $3 ORDER BY day DESC`, [uid, from, to]);
    return ok(rows);
  }));

  server.registerTool("get_digest", {
    description: "The latest stored weekly or monthly AI digest.",
    inputSchema: { kind: z.enum(DIGEST_KINDS) },
  }, run(async ({ kind }) => {
    const { rows } = await query(
      `SELECT period_start::text AS period_start, period_end::text AS period_end, text
         FROM ai_digests WHERE user_id = $1 AND kind = $2 ORDER BY period_start DESC LIMIT 1`, [uid, kind]);
    return rows[0] ? ok({ kind, ...rows[0] }) : fail(`no ${kind} digest yet`);
  }));

  server.registerTool("get_journal", {
    description: "The user's journal entries (mood 1-5, symptoms, medication, caffeine, alcohol, notes) in a day range, oldest first. Max 366 days.",
    inputSchema: rangeArgs,
  }, withRange(async ({ from, to }) => {
    const { rows } = await query(
      `SELECT day::text AS day, kind, value_num, value_text, logged_at FROM journal_entries
        WHERE user_id = $1 AND day BETWEEN $2 AND $3 ORDER BY logged_at, id`, [uid, from, to]);
    return ok(rows);
  }));

  return server;
}

// ── HTTP ──

export const mcpRouter = Router();
const MIN = 60 * 1000;
// A token is 256 bits, so this only caps lookup load; per-token caps a runaway agent loop.
const authFailLimit = rateLimit({ windowMs: 15 * MIN, max: 20 });
const perToken = rateLimit({ windowMs: MIN, max: 120, key: (req) => `t${req.mcpUser.tokenId}` });

mcpRouter.all("/mcp", express.json({ limit: "1mb" }), async (req, res, next) => {
  let user;
  try {
    user = await authenticateToken(req.get("authorization"));
  } catch (err) {
    console.error("[mcp] auth lookup failed:", err.message);
    return res.status(500).json({ error: "internal error" });
  }
  if (user) {
    req.mcpUser = user;
    return next();
  }
  // Count only failures against the per-IP budget.
  authFailLimit(req, res, () => {
    console.warn(`[mcp] rejected token from ${JSON.stringify(req.ip)}`);
    res.set("WWW-Authenticate", 'Bearer realm="vitalix"').status(401).json({ error: "unauthorized" });
  });
}, perToken, async (req, res) => {
  try {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => transport.close());
    await buildMcpServer(req.mcpUser).connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("[mcp] request failed:", err.message);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null });
  }
});
