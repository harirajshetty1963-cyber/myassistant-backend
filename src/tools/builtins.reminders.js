/**
 * BUILT-IN TOOLS: reminders, tasks and the morning brief.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const mem = require("../memory/service");
const registry = require("./registry");
const reminders = require("../reminders/store");
const { parseUserTime } = require("./builtins.shared");

module.exports = function register() {
  registry.register({
    name: "create_reminder",
    description:
      "Create a reminder for the user at a time. AT THAT TIME THE " +
      "ASSISTANT PHONES THEM and says it, and the notification appears as " +
      "well — a reminder is a call by default, because a notification is " +
      "easy to miss and impossible to acknowledge. Say so when you " +
      "confirm: 'I'll call you at four and remind you.'\n" +
      "THEY SAID 'ALARM' → USE set_alarm, NOT THIS. 'Set an alarm for 6', " +
      "'alarm at 5:30' means a real alarm in the phone's own clock app, " +
      "which rings with the app closed and the phone on silent. Only " +
      "'remind me' comes here.\n" +
      "Set quiet true when they asked NOT to be called — 'just remind me', " +
      "'don't call, notify me', 'silent reminder' — or for an undated " +
      "note-to-self, which has no time to ring at.\n" +
      "Set wake_me ONLY when they asked to be WOKEN or insisted it must " +
      "not be missed — that also makes the notification ring like a clock " +
      "through silent mode.\n" +
      "If they want the assistant to actually DO something at that time " +
      "(order food, send a message, call SOMEONE ELSE), use schedule_task.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "What to be reminded of" },
        due_at: {
          type: "string",
          description: "ISO-8601 datetime, or omit if no specific time",
        },
        wake_me: {
          type: "boolean",
          description:
            "True ONLY if the user asked to be woken or said it must not be missed. Rings like an alarm through silent mode.",
        },
        quiet: {
          type: "boolean",
          description:
            "True when they asked NOT to be phoned about it — 'just " +
            "remind me', 'don't call me', 'silent'. Leave it off " +
            "otherwise: a reminder is a call by default.",
        },
        repeat: {
          type: "string",
          enum: ["daily", "weekly", "monthly", "yearly"],
          description:
            "For a reminder that comes back: 'every morning' → daily, 'every " +
            "Monday' → weekly, 'on the 1st of every month' → monthly, " +
            "birthdays and anniversaries → yearly. Needs due_at as well — " +
            "the first occurrence sets the time the series keeps.",
        },
      },
      required: ["text"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const due = parseUserTime(args.due_at, ctx.tzOffsetMin);
      // A TIME THAT COULD NOT BE READ IS NOT "NO TIME".
      //
      // parseUserTime understands ISO-8601 and nothing else, so "tomorrow
      // 9am" came back null — and the reminder was saved with no time at
      // all, confirmed as "Saved", and never rang. Silently dropping the
      // one detail that makes a reminder work is the worst outcome
      // available; asking again costs a sentence.
      if (args.due_at && due === null) {
        return {
          ok: false,
          error:
            `"${String(args.due_at).slice(0, 40)}" is not a datetime I can ` +
            `read. Send due_at as full ISO-8601 in the user's local time ` +
            `with their offset, e.g. 2026-09-14T09:00:00+05:30. Do NOT ` +
            `save it without a time — a reminder with no time never rings.`,
        };
      }
      const ring = args.wake_me === true ? "alarm" : "gentle";
      const repeat = String(args.repeat || "");
      if (repeat && !due) {
        return {
          ok: false,
          error: "a repeating reminder needs a time",
          data: { hint: "Ask what time it should come back at each time." },
        };
      }
      const r = await reminders.create(ctx.userId, args.text, due, ring, {
        repeat,
        tzOffsetMin: ctx.tzOffsetMin,
        deliver: args.quiet === true ? "notify" : "call",
      });
      if (!r) return { ok: false, error: "could not save the reminder" };
      const every = { daily: "every day", weekly: "every week",
                      monthly: "every month", yearly: "every year" }[r.repeat];
      // SAY WHAT WILL ACTUALLY HAPPEN. The store downgrades to a plain
      // notification when calling is not configured or the queue refused,
      // so promising a call here would be a promise the row cannot keep.
      const willCall = r.deliver === "call";
      return {
        ok: true,
        data: r,
        speak: every
          ? (willCall ? `Saved — I'll call you ${every}.` : `Saved — ${every}.`)
          : willCall
            ? "Saved — I'll call you then and remind you."
            : ring === "alarm" ? "Set — it'll ring like an alarm." : "Saved.",
      };
    },
  });

  registry.register({
    name: "update_reminder",
    description:
      "EDIT an existing reminder/appointment — add or change a detail, move " +
      "the time, or reword it: 'the meeting tomorrow is with Allen', 'move my " +
      "3pm reminder to 5', 'change the hackathon meeting to Friday'. Finds " +
      "the reminder by its words/day, applies the change, and the updated " +
      "text is what agenda questions read back — so details like WHO a " +
      "meeting is with are never lost. If nothing matches, say so and offer " +
      "to create it; never pretend an edit happened.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        match: { type: "string", description: "Words identifying the reminder, e.g. 'hackathon meeting'." },
        new_text: { type: "string", description: "The COMPLETE new text, keeping every existing detail plus the change, e.g. 'Meeting regarding Hackathon with Allen'." },
        new_due_at: { type: "string", description: "New ISO-8601 datetime, only if the time changes." },
      },
      required: ["match"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const rows = (await reminders.list(ctx.userId)).filter((r) => !r.done);
      const words = String(args.match || "").toLowerCase()
        .replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w.length >= 3);
      if (!words.length) return { ok: false, error: "say which reminder to change" };
      const scored = rows
        .map((r) => ({ r, hits: words.filter((w) => r.text.toLowerCase().includes(w)).length }))
        .filter((x) => x.hits > 0)
        .sort((a, b) => b.hits - a.hits || Number(b.r.created_at) - Number(a.r.created_at));
      if (!scored.length) {
        return { ok: false, error: "no_matching_reminder",
          data: { hint: "no reminder matches those words — offer to create it instead; do NOT claim an edit happened" } };
      }
      if (scored.length > 1 && scored[0].hits === scored[1].hits) {
        return { ok: false, error: "ambiguous",
          speak: `Which one: "${scored[0].r.text}" or "${scored[1].r.text}"?` };
      }
      const target = scored[0].r;
      const newDue = args.new_due_at ? parseUserTime(args.new_due_at, ctx.tzOffsetMin) : undefined;
      // Same rule as create: an unreadable time must not quietly become
      // "no time", which silently stops the reminder ringing.
      if (args.new_due_at && newDue === null) {
        return {
          ok: false,
          error:
            `"${String(args.new_due_at).slice(0, 40)}" is not a datetime I ` +
            `can read. Send it as full ISO-8601 with the user's offset, ` +
            `e.g. 2026-09-14T09:00:00+05:30.`,
        };
      }
      const updated = await reminders.update(
        ctx.userId, target.id,
        args.new_text ? String(args.new_text) : null,
        newDue !== undefined ? newDue : undefined
      );
      if (!updated) return { ok: false, error: "could not update the reminder" };
      return { ok: true, data: updated, speak: `Updated: ${updated.text}.` };
    },
  });

  registry.register({
    name: "remember_person_date",
    description:
      "Save an important DATE for a person — birthday, anniversary, due " +
      "date: 'Chetan's birthday is 14 September', 'mom's anniversary is " +
      "May 2nd'. The user gets a reminder push the day before, every year.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        person: { type: "string", description: "Person's name" },
        date: {
          type: "string",
          description:
            "The date as YYYY-MM-DD, or MM-DD when the year is unknown",
        },
        label: {
          type: "string",
          description: "What the date is: birthday (default), anniversary, …",
        },
      },
      required: ["person", "date"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const m = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/.exec(
        String(args.date).trim().replace(/^--/, "")
      );
      const month = m ? Number(m[2]) : 0;
      const day = m ? Number(m[3]) : 0;
      if (!m || month < 1 || month > 12 || day < 1 || day > 31) {
        return { ok: false, error: "date must be YYYY-MM-DD or MM-DD" };
      }
      const year = m[1] ? Number(m[1]) : null;
      const label =
        String(args.label || "birthday").trim().slice(0, 40).toLowerCase() ||
        "birthday";
      // Speech drifts names ("Allen" arrives as "Alan"): match the person
      // FUZZILY first, and only create a new card when nobody matches —
      // otherwise every retry mints a duplicate person with its own date.
      const p =
        (await mem.findPerson(ctx.userId, args.person)) ||
        (await mem.upsertPerson(ctx.userId, { name: args.person }));
      const { run } = require("../db");
      await run(
        `INSERT INTO person_dates (user_id,person_id,label,month,day,year,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (user_id,person_id,label)
         DO UPDATE SET month=$4, day=$5, year=$6`,
        [ctx.userId, p.id, label, month, day, year, Date.now()]
      );
      return {
        ok: true,
        data: { person: p.name, label, month, day, year },
        speak: `Saved — I'll remind you the day before ${p.name}'s ${label}.`,
      };
    },
  });

  registry.register({
    name: "set_morning_brief",
    description:
      "Control the user's morning brief push — 'send my brief at 7', " +
      "'stop the morning notifications', 'start my daily summary again'. " +
      "The brief is one push at the start of the day with their agenda, " +
      "waiting messages and open promises.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        enabled: { type: "boolean", description: "false turns the daily push off" },
        hour: {
          type: "integer",
          description: "Local hour 0-23 to deliver it (e.g. 7 for 7 am)",
        },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { run, one } = require("../db");
      if (typeof args.enabled === "boolean") {
        await run(`UPDATE users SET brief_push=$2 WHERE id=$1`, [
          ctx.userId, args.enabled ? 1 : 0,
        ]);
      }
      if (Number.isInteger(args.hour) && args.hour >= 0 && args.hour <= 23) {
        await run(`UPDATE users SET brief_hour=$2 WHERE id=$1`, [
          ctx.userId, args.hour,
        ]);
      }
      const u = await one(
        `SELECT brief_push, brief_hour FROM users WHERE id=$1`,
        [ctx.userId]
      );
      if (!u) return { ok: false, error: "no profile to set the brief on — sign in again" };
      const on = u.brief_push !== 0;
      const hr = Number.isFinite(Number(u.brief_hour)) && u.brief_hour !== null
        ? Number(u.brief_hour)
        : 8;
      return {
        ok: true,
        data: { enabled: on, hour: hr },
        speak: on
          ? `Morning brief is on, around ${hr === 0 ? 12 : hr % 12 || 12} ${hr < 12 ? "am" : "pm"}.`
          : "Morning brief is off.",
      };
    },
  });

  // ---------------- SCHEDULED TASKS (do X at time Y) ----------------
  const jobsQ = require("../infra/jobs");

  registry.register({
    name: "schedule_task",
    description:
      "Schedule ANY task to run automatically at a later time — 'order " +
      "biryani from Swiggy at 11', 'call Allen at 1:50 and tell him the " +
      "meeting moved', 'send a message to Manish tomorrow morning'. " +
      "When the user wants something DONE later (not just a reminder), " +
      "use this instead of doing it now or refusing — INCLUDING 'call X " +
      "at TIME and ask/tell them Y': at that moment the assistant places " +
      "the call itself, speaks with them, and reports their answer back; " +
      "a plain 'call X at TIME' makes the user's own phone dial. Pass " +
      "the task self-contained with every detail needed to execute it " +
      "with no one present. For notify-me-only reminders use " +
      "create_reminder.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description:
            "The full task, self-contained, e.g. 'Order one chicken biryani from Swiggy from my usual restaurant'",
        },
        when: {
          type: "string",
          description: "When to run it — ISO-8601 datetime in the user's local time",
        },
        repeat: {
          type: "string",
          enum: ["daily", "weekly", "monthly"],
          description:
            "Repeat the task on this cadence starting from `when` — for " +
            "'every day at 9', 'every Sunday'. Omit for a one-time task.",
        },
      },
      required: ["task", "when"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      let at = parseUserTime(args.when, ctx.tzOffsetMin);
      if (!at) return { ok: false, error: "could not understand the time — ask which exact time" };
      let delayMs = at - Date.now();
      // "IN A MINUTE" ARRIVES AS A TIME THAT HAS JUST PASSED. The model
      // knows the clock only to the minute, as of when the conversation
      // began, so "call him in one minute" is written as the next whole
      // minute — often seconds away or already behind us. Refusing those
      // turned away 38 of 110 requests (2026-09-27), and the refusal's own
      // words ("just do the task now") made the model do it at once, not
      // at the time asked. A time from 3 minutes ago to 15 seconds ahead
      // is "about a minute from now", and the reply says the real time.
      const tz = Number.isFinite(ctx.tzOffsetMin) ? ctx.tzOffsetMin : 330;
      const clockOf = (ms) => {
        const local = new Date(ms + tz * 60_000);
        const hr = local.getUTCHours();
        return `${hr % 12 || 12}:${String(local.getUTCMinutes()).padStart(2, "0")} ${hr < 12 ? "am" : "pm"}`;
      };
      if (delayMs < -180_000) {
        // The clock in a live prompt is the one from when the conversation
        // began, so give the model the real one to work "in 5 minutes" out
        // from, or the user's answer is refused all over again.
        return {
          ok: false,
          error:
            `that time has already passed (the user's clock reads ${clockOf(Date.now())}) — ` +
            "ask the user which time they meant",
        };
      }
      const asked = at;
      const soon = delayMs < 15_000;
      if (soon) {
        at = Date.now() + 60_000;
        delayMs = 60_000;
      }
      if (delayMs > 60 * 24 * 3600_000) {
        return { ok: false, error: "that is more than 60 days away — too far to schedule" };
      }
      const { one } = require("../db");
      const pending = await one(
        `SELECT COUNT(*)::int AS n FROM jobs
          WHERE user_id=$1 AND kind='scheduled_task' AND status='pending'`,
        [ctx.userId]
      );
      if (pending.n >= 25) {
        return { ok: false, error: "25 tasks already scheduled — cancel one first" };
      }
      const repeat = ["daily", "weekly", "monthly"].includes(args.repeat)
        ? args.repeat
        : null;
      const payload = {
        task: String(args.task).slice(0, 800),
        tzOffsetMin: tz,
      };
      if (repeat) {
        payload.repeat = repeat;
        // Monthly recurrence keeps the ORIGINAL day-of-month ("the 31st")
        // even after passing through a short month that clamped it.
        payload.anchorDay = new Date(asked + tz * 60_000).getUTCDate();
        // Only the FIRST run moves. "Every day at 9", asked at 9:02, runs
        // at 9:03 today and at 9:00 after that — the series counts on from
        // the time asked, not from 9:03 forever (see reenqueueIfRecurring).
        if (soon) payload.repeatFrom = asked;
      }
      const id = await jobsQ.enqueue("scheduled_task", payload, {
        userId: ctx.userId,
        delayMs,
      });
      // A call-task confirmation must promise the RIGHT thing, and there
      // are TWO right things. A bare "call X at 6" rings the user's own
      // phone so they can speak; "call X at 6 and tell them Y" is placed
      // by the assistant from its own number, which is a different promise
      // — and the old wording made both sound like the first, so a user
      // who asked for a message to be delivered was told their phone would
      // dial. It also depends on the relay being configured at all.
      const isCall = /\b(call|dial|ring)\b/i.test(payload.task);
      const delivers =
        isCall &&
        /\b(tell|inform|ask|say|remind|let\s+(him|her|them)\s+know|convey|check\s+with)\b/i.test(payload.task) &&
        require("../agents/agentCall").enabled();
      // A moved time is said out loud, so nobody waits for the old one.
      const clock = clockOf(at);
      const atWhen = soon ? `at ${clock}, a minute from now` : "at that time";
      const series = repeat ? (soon ? `, then ${repeat} at ${clockOf(asked)}` : `, ${repeat}`) : "";
      return {
        ok: true,
        data: { id, runAt: new Date(at).toISOString(), repeat, ...(soon ? { movedTo: clock } : {}) },
        speak: delivers
          ? `Done — I'll call them myself ${atWhen}${series}, and tell you what they say.`
          : isCall
          ? `Done — ${atWhen}${soon ? "," : ""} your phone will place the call itself${series}.`
          : repeat
            ? `Scheduled ${repeat}${soon ? ` at ${clockOf(asked)}, the first one at ${clock}, a minute from now` : ""} — I'll do it each time and send you the outcome.`
            : soon
              ? `Scheduled for ${clock}, a minute from now — I'll do it then and send you the outcome.`
              : "Scheduled — I'll do it then and send you the outcome.",
      };
    },
  });

  registry.register({
    name: "list_scheduled_tasks",
    description:
      "List the user's scheduled tasks — upcoming ones and recent " +
      "outcomes. Use for 'what have I scheduled', 'did my 11 pm order go " +
      "through'.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { query } = require("../db");
      const rows = await query(
        `SELECT id, payload, status, run_after, last_error FROM jobs
          WHERE user_id=$1 AND kind='scheduled_task'
          ORDER BY run_after DESC LIMIT 20`,
        [ctx.userId]
      );
      if (!rows.length) return { ok: true, data: [], speak: "Nothing scheduled." };
      return {
        ok: true,
        data: rows.map((r) => ({
          id: Number(r.id),
          task: r.payload?.task || "",
          status: r.status,
          runAt: new Date(Number(r.run_after)).toISOString(),
          repeat: r.payload?.repeat || null,
          outcome: r.last_error || null,
        })),
      };
    },
  });

  registry.register({
    name: "cancel_scheduled_task",
    description:
      "Cancel a scheduled task before it runs — 'cancel the biryani " +
      "order', 'don't call Allen tonight'. List first if the id is unknown.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer", description: "Task id from list_scheduled_tasks" } },
      required: ["id"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { run } = require("../db");
      const n = await run(
        `UPDATE jobs SET status='cancelled', updated_at=$3
          WHERE id=$1 AND user_id=$2 AND kind='scheduled_task' AND status='pending'`,
        [Number.isFinite(Number(args.id)) ? Number(args.id) : -1, ctx.userId, Date.now()]
      );
      return n > 0
        ? { ok: true, speak: "Cancelled." }
        : { ok: false, error: "no pending scheduled task with that id" };
    },
  });

  registry.register({
    name: "list_reminders",
    description:
      "The user's upcoming agenda: reminders, tasks, appointments AND " +
      "patient/client recalls. USE THIS to answer 'do I have any meetings/" +
      "appointments/anything tomorrow', 'what's on Friday', 'am I free on " +
      "the 12th' — answer ONLY from what it returns (each entry carries a " +
      "human-readable `when`). Pass `day` to filter to one day.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        day: {
          type: "string",
          description:
            "'today', 'tomorrow' or a YYYY-MM-DD date — only that user-local day. Omit for everything upcoming.",
        },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const tz = Number.isFinite(ctx.tzOffsetMin) ? ctx.tzOffsetMin : 330;
      const localDay = (ms) => {
        const d = new Date(ms + tz * 60_000);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
      };
      let wantDay = null;
      const dayArg = String(args.day || "").trim().toLowerCase();
      if (dayArg === "today") wantDay = localDay(Date.now());
      else if (dayArg === "tomorrow") wantDay = localDay(Date.now() + 86_400_000);
      else if (/^\d{4}-\d{2}-\d{2}$/.test(dayArg)) wantDay = dayArg;

      const humanize = (ms) => {
        if (!Number.isFinite(ms) || ms <= 0) return "no set time";
        const day = localDay(ms);
        const rel =
          day === localDay(Date.now()) ? "today" :
          day === localDay(Date.now() + 86_400_000) ? "tomorrow" : null;
        const t = new Date(ms).toLocaleString("en-IN", {
          weekday: rel ? undefined : "short", day: rel ? undefined : "numeric",
          month: rel ? undefined : "short",
          hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata",
        });
        return rel ? `${rel} ${t}` : t;
      };

      const rows = await reminders.list(ctx.userId);
      const items = rows
        .filter((r) => !r.done)
        .map((r) => ({ kind: "reminder", id: r.id, text: r.text, dueAt: Number(r.due_at) || null,
          when: humanize(Number(r.due_at)) }))
        .filter((r) => !wantDay || (r.dueAt && localDay(r.dueAt) === wantDay));

      // A professional's recalls ARE their appointments — include them.
      try {
        const practice = require("../practice/store");
        const { one } = require("../db");
        const recs = await practice.listRecalls(ctx.userId, { limit: 50 });
        for (const r of recs) {
          const due = Number(r.due_at);
          if (wantDay && localDay(due) !== wantDay) continue;
          const c = await one("SELECT name FROM clients WHERE id = $1 AND user_id = $2",
            [r.client_id, ctx.userId]);
          items.push({
            kind: "recall",
            text: `Recall: ${c?.name || "client"}${r.note ? ` — ${r.note}` : ""}`,
            dueAt: due, when: humanize(due),
          });
        }
      } catch (_) {}
      items.sort((a, b) => (a.dueAt || Infinity) - (b.dueAt || Infinity));

      if (!items.length) {
        return { ok: true, data: [],
          speak: wantDay
            ? `Nothing scheduled ${dayArg === "today" || dayArg === "tomorrow" ? dayArg : "on " + wantDay}.`
            : "Nothing scheduled." };
      }
      return { ok: true, data: items };
    },
  });
};
