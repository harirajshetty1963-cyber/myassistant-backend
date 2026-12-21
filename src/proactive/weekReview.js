/**
 * THE WEEK IN REVIEW, FOR EVERYONE (2026-12-21). weeklyReport.js tells a
 * doctor or an advocate about their practice; this is the same idea for any
 * user, by voice: "how was my week", "weekly review", "what did you do for
 * me this week".
 *
 *   Done     promises kept in the last 7 days
 *   Slipped  promises whose date passed in those 7 days and are still open
 *   AIRA     what the assistant did for them: calls placed, messages and
 *            emails sent, calendar events made, orders and rides booked
 *   Next     open promises due in the coming 7 days
 *
 * Only counts that are in the database are said, from executed_actions
 * (actions/store.js, ok = 1 only) and commitments. Nothing is estimated.
 */
const { query } = require("../db");

const DAY = 86_400_000;

// Which logged tools count as which kind of work done for the user.
const KINDS = {
  calls: ["place_phone_call"],
  messages: ["send_whatsapp_message", "send_agent_message", "send_video_note"],
  emails: ["email_send", "email_reply"],
  events: ["create_calendar_event", "create_reminder", "schedule_task"],
  orders: ["order_food", "order_groceries", "order_medicines", "book_ride", "book_movie_tickets", "mobile_recharge"],
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The spoken review. Pure: tested on its own. */
function speakReview(r) {
  const bits = [];
  if (r.kept || r.slipped.length) {
    const kept = r.kept ? `You kept ${plural(r.kept, "promise", "promises")}` : "";
    const slip = r.slipped.length
      ? `${r.slipped.length === 1 ? `"${r.slipped[0]}" slipped` : `${r.slipped.length} slipped, starting with "${r.slipped[0]}"`}`
      : "";
    bits.push(`${[kept, slip].filter(Boolean).join(", and ")}.`.replace(/^./, (c) => c.toUpperCase()));
  }
  const did = [];
  const a = r.actions;
  if (a.calls) did.push(plural(a.calls, "call", "calls"));
  if (a.messages) did.push(plural(a.messages, "message", "messages"));
  if (a.emails) did.push(plural(a.emails, "email", "emails"));
  if (a.events) did.push(plural(a.events, "reminder or event", "reminders and events"));
  if (a.orders) did.push(plural(a.orders, "booking or order", "bookings and orders"));
  if (did.length) {
    const list = did.length === 1 ? did[0] : `${did.slice(0, -1).join(", ")} and ${did[did.length - 1]}`;
    bits.push(`I handled ${list} for you.`);
  }
  if (r.dueNext.length) {
    bits.push(`Coming up: ${plural(r.dueNext.length, "promise", "promises")} due this week, the first is "${r.dueNext[0]}".`);
  }
  if (!bits.length) {
    return "It was a quiet week: no promises tracked and nothing done through me yet. Tell me what you're working on and I'll keep track.";
  }
  return bits.join(" ");
}

async function review(userId, { now = Date.now() } = {}) {
  const uid = Number(userId);
  const start = now - 7 * DAY;
  const [keptRows, slipRows, nextRows, actRows] = await Promise.all([
    query(`SELECT COUNT(*)::int AS n FROM commitments
            WHERE user_id=$1 AND status='done' AND updated_at >= $2 AND updated_at < $3`, [uid, start, now]).catch(() => []),
    query(`SELECT text FROM commitments
            WHERE user_id=$1 AND status='open' AND due_at >= $2 AND due_at < $3
            ORDER BY due_at LIMIT 10`, [uid, start, now]).catch(() => []),
    query(`SELECT text FROM commitments
            WHERE user_id=$1 AND status='open' AND due_at >= $2 AND due_at < $3
            ORDER BY due_at LIMIT 10`, [uid, now, now + 7 * DAY]).catch(() => []),
    query(`SELECT tool, COUNT(*)::int AS n FROM executed_actions
            WHERE user_id=$1 AND ok=1 AND created_at >= $2 AND created_at < $3
            GROUP BY tool`, [uid, start, now]).catch(() => []),
  ]);
  const byTool = new Map(actRows.map((r) => [r.tool, Number(r.n)]));
  const actions = {};
  for (const [k, tools] of Object.entries(KINDS)) {
    actions[k] = tools.reduce((s, t) => s + (byTool.get(t) || 0), 0);
  }
  const clip = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 80);
  return {
    from: start,
    to: now,
    kept: Number(keptRows[0]?.n || 0),
    slipped: slipRows.map((r) => clip(r.text)),
    dueNext: nextRows.map((r) => clip(r.text)),
    actions,
  };
}

function registerWeekReviewTool(registry) {
  registry.register({
    name: "week_review",
    description:
      "THE WEEK IN REVIEW — the last 7 days: promises kept and slipped, what the assistant " +
      "did for them (calls, messages, emails, reminders, bookings), and promises due in the " +
      "coming week: 'how was my week', 'weekly review', 'what did you do for me this week', " +
      "'what slipped this week', 'plan my week'. Say it in two or three sentences; offer to " +
      "plan the slipped ones into the coming days.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const uid = Number(ctx && ctx.userId);
      if (!Number.isInteger(uid) || uid <= 0) return { ok: false, error: "not signed in" };
      const r = await review(uid);
      return { ok: true, speak: speakReview(r), data: r };
    },
  });
}

module.exports = { review, speakReview, registerWeekReviewTool, KINDS };
