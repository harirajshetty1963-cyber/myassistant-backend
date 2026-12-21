/**
 * PLAN MY DAY, BY VOICE (2026-12-21).
 *
 *   plan_day   "plan my day", "how should I spend today", "re-plan my day,
 *              the 3 pm moved", "plan today, I must finish the deck".
 *
 * The AI day plan (workspace/service.js planDay) existed only behind the
 * Workspace screen. This is the voice door to it. The plan is built around
 * every fixed item on the user's day (calendar meetings with their spans,
 * bookings, recalls, timed reminders) and their open promises, and never
 * puts a block on top of a meeting.
 *
 * Priorities are taken from the conversation: Today's 3 (Momentum) was
 * removed from the product on 2026-09-29. Said once, they stay with today's
 * plan, so a later re-plan keeps them.
 *
 * The phone shows the plan when it knows deviceAction 'show_day_plan';
 * older builds ignore the action and the spoken answer still stands.
 */
const svc = require("./service");

function uidOf(ctx) {
  const uid = Number(ctx && ctx.userId);
  return Number.isInteger(uid) && uid > 0 ? uid : null;
}

function tzOf(ctx) {
  const n = Number(ctx && ctx.tzOffsetMin);
  return Number.isFinite(n) && Math.abs(n) <= 14 * 60 ? n : 330;
}

function clockNow(tz) {
  const d = new Date(Date.now() + tz * 60_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** "14:30" → "2:30 pm" — spoken times, not 24-hour digits. */
function spokenTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${suffix}` : `${h12} ${suffix}`;
}

/** What to say: the count of meetings, the next one or two blocks, the note. */
function speakPlan(plan, tz) {
  const now = clockNow(tz);
  const ahead = plan.blocks.filter((b) => b.end > now);
  const meetings = ahead.filter((b) => b.kind === "meeting").length;
  const bits = [];
  if (!ahead.length) {
    bits.push("There's nothing left to plan today.");
  } else {
    const [a, b] = ahead;
    const first = a.start <= now ? `Right now: ${a.title}, until ${spokenTime(a.end)}.`
      : `First, ${a.title} at ${spokenTime(a.start)}.`;
    bits.push(first);
    if (b) bits.push(`Then ${b.title} at ${spokenTime(b.start)}.`);
    if (meetings) bits.push(`${meetings} ${meetings === 1 ? "meeting" : "meetings"} ahead.`);
  }
  if ((plan.failed || []).includes("calendar")) {
    bits.push("I couldn't reach your calendar, so meetings may be missing.");
  }
  if (plan.note) bits.push(plan.note);
  return bits.join(" ");
}

async function runPlanDay(args, ctx) {
  const uid = uidOf(ctx);
  if (!uid) return { ok: false, error: "not signed in" };
  const tz = tzOf(ctx);
  const priorities = Array.isArray(args?.priorities) && args.priorities.length ? args.priorities : null;
  let plan;
  try {
    plan = await svc.planDay(uid, tz, { force: args?.replan === true, priorities });
  } catch (e) {
    if (e instanceof svc.WorkspaceError) return { ok: false, error: e.message };
    throw e;
  }
  return {
    ok: true,
    speak: speakPlan(plan, tz),
    data: {
      day: plan.day,
      blocks: plan.blocks,
      priorities: plan.priorities || [],
      failed: plan.failed || [],
      note: plan.note || "",
    },
    deviceAction: { type: "show_day_plan", plan: { day: plan.day, blocks: plan.blocks, note: plan.note || "", failed: plan.failed || [] } },
  };
}

async function runFindSlots(args, ctx) {
  const uid = uidOf(ctx);
  if (!uid) return { ok: false, error: "not signed in" };
  const tz = tzOf(ctx);
  const out = await require("./slots").findSlots(uid, {
    when: args?.when, durationMin: args?.duration_min, earliest: args?.earliest, latest: args?.latest, tz,
  });
  if (!out.linked) {
    return {
      ok: false,
      error: "calendar not linked",
      speak: "I need your Google Calendar for that. Open the Hub, tap Connected Apps, and link it once.",
    };
  }
  const who = String(args?.with || "").trim().slice(0, 60);
  if (!out.slots.length) {
    return {
      ok: true,
      data: { slots: [] },
      speak: "I couldn't find a free slot in working hours then. Want me to look at another day, or earlier or later hours?",
    };
  }
  const said = out.slots.map((s) => s.label);
  const list = said.length === 1 ? said[0] : `${said.slice(0, -1).join(", ")} or ${said[said.length - 1]}`;
  return {
    ok: true,
    speak: `You're free ${list}. Which one should I book${who ? ` with ${who}` : ""}?`,
    data: {
      durationMin: out.durationMin,
      with: who,
      slots: out.slots.map((s) => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString(), label: s.label })),
    },
    deviceAction: {
      type: "show_slots",
      with: who,
      title: String(args?.title || "").trim().slice(0, 90),
      durationMin: out.durationMin,
      slots: out.slots.map((s) => ({ start: s.start, end: s.end, label: s.label })),
    },
  };
}

function registerWorkspaceTools(registry) {
  registry.register({
    name: "find_meeting_slots",
    description:
      "FIND A FREE TIME on the user's calendar to meet someone or do something: 'find 30 " +
      "minutes with Ravi next week', 'when am I free tomorrow for an hour', 'find time for " +
      "a call with the bank on Thursday', 'suggest a slot for the gym', 'Ravi se milne ka " +
      "time nikalo'. Returns three free slots spread across days; say them and ask which " +
      "one. When they pick, book it with create_calendar_event (the chosen start and the " +
      "duration); offer to email the person only if they want. Not for 'what's on my " +
      "calendar' (show_schedule).",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        with: { type: "string", description: "Who the meeting is with, if anyone" },
        title: { type: "string", description: "What it is, e.g. 'Call with Ravi about the deck'" },
        duration_min: { type: "number", description: "Length in minutes (default 30)" },
        when: {
          type: "string",
          description: "'today', 'tomorrow', a weekday ('thursday'), 'this week', 'next week' or YYYY-MM-DD; empty = the next five working days",
        },
        earliest: { type: "string", description: "Earliest start, HH:MM 24-hour (default 10:00)" },
        latest: { type: "string", description: "Latest end, HH:MM 24-hour (default 19:00)" },
      },
    },
    execute: runFindSlots,
  });

  registry.register({
    name: "plan_day",
    description:
      "PLAN MY DAY — lay out today as time blocks around the user's meetings, appointments, " +
      "reminders and open promises: 'plan my day', 'how should I spend today', 'make a plan " +
      "for today', 'what should I work on and when', 're-plan my day', 'my 3 pm moved, redo " +
      "the plan', 'aaj ka plan banao'. If they say what matters today ('I must finish the " +
      "deck and call the bank'), pass those as priorities, most important first. If they " +
      "ask to plan and say nothing about priorities, plan anyway, then ask in one short line " +
      "whether there's one thing that must get done. replan true when something changed or " +
      "they ask to redo it. The plan is shown on screen: say the next one or two blocks, " +
      "never the whole list. Not for a list of today's meetings (show_schedule) or the " +
      "morning brief (daily_brief).",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        priorities: {
          type: "array",
          items: { type: "string" },
          description: "What must get done today, in their words, most important first (at most 5)",
        },
        replan: { type: "boolean", description: "true to make a fresh plan instead of the saved one" },
      },
    },
    execute: runPlanDay,
  });
}

module.exports = { registerWorkspaceTools, speakPlan, spokenTime, runFindSlots };
