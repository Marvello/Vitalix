import { Router } from "express";
import { requireAuth } from "../auth/middleware.js";
import { verify, DUMMY_HASH } from "../auth/passwords.js";
import { clearAuthCookies } from "./auth.js";
import { query, withTransaction } from "../db.js";
import { rateLimit } from "../rateLimit.js";
import { todayIn } from "../ai/recommendations.js";
import { streamExport, healthDaysCsv } from "../exportData.js";
import { newApiToken } from "../mcp.js";
import { hashToken } from "../auth/tokens.js";

export const accountRouter = Router();

const HOUR = 60 * 60 * 1000;
const byUser = (req) => req.user.id;
const exportLimit = rateLimit({ windowMs: HOUR, max: 3, key: byUser });
const deleteLimit = rateLimit({ windowMs: HOUR, max: 5, key: byUser });

const LAST_ADMIN = "You are the only enabled admin. Promote another admin before deleting this account.";

/**
 * Verifies the password and deletes the user in one transaction. Returns
 * { status: 204 | 403 | 409, error? }. users -> every other table is ON DELETE
 * CASCADE (refresh tokens included), so there is nothing left to revoke afterwards.
 */
async function deleteAccount(userId, password, typedEmail) {
  const { rows } = await query("SELECT email, role, password_hash FROM users WHERE id = $1", [userId]);
  const user = rows[0];
  // Always run one bcrypt comparison, even if the row vanished or has no hash.
  const ok = await verify(typeof password === "string" ? password : "", user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) return { status: 403, error: "Wrong password" };
  if (typedEmail !== undefined && String(typedEmail).trim().toLowerCase() !== user.email.toLowerCase())
    return { status: 400, error: "Typed email does not match your account email." };
  return withTransaction(async (client) => {
    // Lock the enabled admins so two admins deleting themselves concurrently can't both pass.
    const admins = (await client.query("SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL FOR UPDATE")).rows;
    if (admins.length === 1 && Number(admins[0].id) === userId) return { status: 409, error: LAST_ADMIN };
    await client.query("DELETE FROM users WHERE id = $1", [userId]);
    return { status: 204 };
  });
}

accountRouter.delete("/api/account", requireAuth, deleteLimit, async (req, res) => {
  const r = await deleteAccount(req.user.id, req.body?.password);
  if (r.status !== 204) return res.status(r.status).json({ error: r.error });
  clearAuthCookies(res);
  res.sendStatus(204);
});

const tokenLimit = rateLimit({ windowMs: HOUR, max: 20, key: byUser });
const MAX_TOKENS = 20;

/** Renders the account page; `extra` carries error / newToken for one response. */
async function renderAccount(req, res, status = 200, extra = {}) {
  const [{ rows }, { rows: tokens }] = await Promise.all([
    query("SELECT email, role FROM users WHERE id = $1", [req.user.id]),
    query(`SELECT id, name, created_at, last_used_at, revoked_at FROM api_tokens
            WHERE user_id = $1 ORDER BY revoked_at IS NOT NULL, created_at DESC`, [req.user.id]),
  ]);
  const base = process.env.APP_BASE_URL || `${req.protocol}://${req.get("host")}`;
  res.status(status).render("account", {
    email: rows[0].email, userRole: rows[0].role, error: null, tokens,
    mcpUrl: `${base.replace(/\/$/, "")}/mcp`, newToken: null, tokenError: null, ...extra,
  });
}

accountRouter.get("/account", requireAuth, (req, res) => renderAccount(req, res));

// MCP access tokens. The plaintext is shown once in this response and never stored.
accountRouter.post("/account/tokens", requireAuth, tokenLimit, async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (name.length < 1 || name.length > 60) return renderAccount(req, res, 400, { tokenError: "Name must be 1-60 characters." });
  const { rows } = await query("SELECT count(*)::int AS n FROM api_tokens WHERE user_id = $1 AND revoked_at IS NULL", [req.user.id]);
  if (rows[0].n >= MAX_TOKENS) return renderAccount(req, res, 409, { tokenError: `At most ${MAX_TOKENS} active tokens. Revoke one first.` });
  const token = newApiToken();
  await query("INSERT INTO api_tokens (user_id, name, token_hash) VALUES ($1, $2, $3)", [req.user.id, name, hashToken(token)]);
  console.log(`[account] user ${req.user.id} created MCP token ${JSON.stringify(name)}`);
  res.set("Cache-Control", "no-store");
  renderAccount(req, res, 201, { newToken: token });
});

accountRouter.post("/account/tokens/:id/revoke", requireAuth, async (req, res) => {
  if (/^\d{1,15}$/.test(req.params.id)) {
    const { rowCount } = await query("UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
      [req.params.id, req.user.id]);
    if (rowCount) console.log(`[account] user ${req.user.id} revoked MCP token ${req.params.id}`);
  }
  res.redirect(303, "/account");
});

accountRouter.post("/account/delete", requireAuth, deleteLimit, async (req, res) => {
  const { password, email: typed } = req.body || {};
  const r = await deleteAccount(req.user.id, password, typeof typed === "string" ? typed : "");
  if (r.status !== 204) {
    return renderAccount(req, res, r.status, { error: r.error });
  }
  clearAuthCookies(res);
  res.redirect("/login?deleted=1");
});

async function attachment(req, res, ext, type) {
  const day = todayIn(req.user.timezone, req.app.locals.now?.() ?? new Date()); // app.locals.now: test clock
  res.set({ "Content-Type": type, "Content-Disposition": `attachment; filename="vitalix-export-${day}.${ext}"`, "Cache-Control": "no-store" });
}

accountRouter.get("/account/export.json", requireAuth, exportLimit, async (req, res, next) => {
  try {
    await attachment(req, res, "json", "application/json; charset=utf-8");
    const finished = await streamExport(res, req.user.id);
    if (finished) res.end(); else res.destroy();
  } catch (err) {
    // Headers/body may already be on the wire: a truncated file must not look complete.
    if (res.headersSent) { console.error("[export] failed mid-stream:", err.message); return res.destroy(); }
    next(err);
  }
});

accountRouter.get("/account/export-days.csv", requireAuth, exportLimit, async (req, res) => {
  await attachment(req, res, "csv", "text/csv; charset=utf-8");
  res.send(await healthDaysCsv(req.user.id));
});
