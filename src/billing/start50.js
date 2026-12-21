/**
 * ─────────────────────────────────────────────────────────────────────────
 *  EVERYONE STARTS AT 50 CREDITS (owner, 2026-12-21: "for all the existing
 *  users, set the credits as 50 … for a fresh registered user, he gets 50
 *  … the people I set as unlimited should see the credits as unlimited",
 *  and "there is no daily limit credits cap").
 *
 *  Runs ONCE per server database, at startup, claimed through a
 *  billing_settings row so a restart or a second instance never runs it
 *  again:
 *
 *   - Every existing account's credits become 50, in the bought pot (so
 *     they count as paid credits and unlock the HD voice until used).
 *     Someone who PAID for credits keeps what they have if it is more:
 *     money already taken is never taken back.
 *   - Unlimited accounts (manual plans, admin panel) are left alone.
 *   - The welcome gift becomes 50 and no longer waits for a verified
 *     number; an existing account is marked as already welcomed, so the
 *     50 here is not doubled.
 *   - The Free plan's daily allowance becomes 0: one balance that goes
 *     down as it is used, no daily pot.
 *   - No trial plan and no daily streak gifts (three tiers only).
 *   - A wallet that was switched off is switched to "observe": usage is
 *     counted and shown, nothing is ever refused.
 *
 *  Every change is written to the wallet ledger with a reference, so each
 *  account's change can be seen in its Wallet activity.
 * ─────────────────────────────────────────────────────────────────────────
 */
const { query, one, tx } = require("../db");
const store = require("./store");

const CLAIM_KEY = "start_credits_50_v1";
const AMOUNT = 50;

/** Claims the one run. True for the caller that got it. */
async function claim(now = Date.now()) {
  await store.migrate();
  const row = await one(
    `INSERT INTO billing_settings (key, value, updated_at) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO NOTHING RETURNING key`,
    [CLAIM_KEY, JSON.stringify({ at: now, amount: AMOUNT }), now]);
  return Boolean(row);
}

/** The owner-editable settings this decision changes. */
async function settleSettings() {
  const s = await store.settings(true);
  const growth = s.get("growth");
  // Three tiers only: no trial plan, no daily gifts (owner, 2026-12-21).
  await store.setSetting("growth", { ...(growth && typeof growth === "object" ? growth : {}),
    welcome: AMOUNT, trialDays: 0, streakStep: 0, streakWeek: 0 });
  const plans = s.get("plans");
  if (Array.isArray(plans) && plans.length) {
    await store.setSetting("plans", plans.map((p) => (p && p.id === "free" ? { ...p, freeDaily: 0 } : p)));
  }
  const mode = s.get("mode");
  const envMode = String(process.env.CREDITS || "off").trim().toLowerCase();
  if ((mode || envMode) === "off") await store.setSetting("mode", "observe");
}

/** One account to 50. Returns what happened, for the log and the tests. */
async function setOne(userId, { paid = false } = {}) {
  const uid = Number(userId);
  await store.ensure(uid);
  return tx(async (c) => {
    const ref = `start50-${uid}`;
    if ((await c.query("SELECT 1 FROM wallet_ledger WHERE ref = $1", [ref])).rows[0]) return "done";
    const w = (await c.query("SELECT pack_left FROM wallets WHERE user_id = $1 FOR UPDATE", [uid])).rows[0];
    const had = Number(w?.pack_left || 0);
    const next = paid ? Math.max(had, AMOUNT) : AMOUNT;
    await c.query("UPDATE wallets SET pack_left = $2, updated_at = $3 WHERE user_id = $1", [uid, next, Date.now()]);
    await c.query(
      `INSERT INTO wallet_ledger (user_id, at, kind, credits, what, ref) VALUES ($1,$2,'grant',$3,$4,$5)`,
      [uid, Date.now(), next - had, `Credits set to ${next}`, ref]);
    // Already welcomed: the 50 above is this account's start.
    await c.query(
      `INSERT INTO wallet_ledger (user_id, at, kind, credits, what, ref) VALUES ($1,$2,'grant',0,'Welcome credits (in your starting 50)',$3)
       ON CONFLICT (ref) WHERE ref IS NOT NULL DO NOTHING`,
      [uid, Date.now(), `welcome-${uid}`]);
    return paid && had > AMOUNT ? "kept" : "set";
  });
}

/** The whole run. Safe to call on every start: only the first call works. */
async function run({ now = Date.now(), log = console.log } = {}) {
  if (!(await claim(now))) return null;
  await settleSettings();
  const manual = (await store.settings(true)).get("manual_plans") || {};
  const unlimited = new Set(Object.entries(manual)
    .filter(([, v]) => v && v.unlimited).map(([k]) => Number(k)));
  const paid = new Set((await query(
    "SELECT DISTINCT user_id FROM wallet_orders WHERE status = 'paid'").catch(() => []))
    .map((r) => Number(r.user_id)));
  const users = await query("SELECT id FROM users ORDER BY id");
  const out = { set: 0, kept: 0, unlimited: 0, failed: 0 };
  for (const u of users) {
    const id = Number(u.id);
    if (unlimited.has(id)) { out.unlimited++; continue; }
    try {
      const r = await setOne(id, { paid: paid.has(id) });
      if (r === "kept") out.kept++; else if (r === "set") out.set++;
    } catch (e) {
      out.failed++;
      console.warn(`start50: user ${id} failed:`, e.message);
    }
  }
  log(`wallet: everyone starts at ${AMOUNT} credits — ${out.set} set, ${out.kept} kept (paid, more than ${AMOUNT}), ` +
    `${out.unlimited} unlimited untouched, ${out.failed} failed`);
  return out;
}

module.exports = { run, setOne, claim, AMOUNT, CLAIM_KEY };
