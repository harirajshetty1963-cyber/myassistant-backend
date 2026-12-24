/**
 * BUILT-IN TOOLS: the linked Google calendar.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const { parseUserTime } = require("./builtins.shared");

module.exports = function register() {
  /* ---------------------------------------------------------------- */
  /* CALENDAR                                                          */
  /*                                                                   */
  /* Creating an event used to be a REGEX INTENT wired into the SSE    */
  /* path alone, so the app's main screen — live mode — could not put  */
  /* anything in the diary at all. Nothing could change or cancel an   */
  /* event, and "what's on today" read the reminders table and never   */
  /* the calendar, so a meeting the user could see in Google was       */
  /* invisible to the assistant that was supposed to know their day.   */
  /*                                                                   */
  /* Editing and cancelling resolve the event FIRST and refuse when    */
  /* more than one matches — the same discipline update_reminder uses. */
  /* Guessing which meeting to delete is not a recoverable mistake.    */
  /* ---------------------------------------------------------------- */

  const googleLinked = async (userId) => {
    try {
      return Boolean(await require("../google/tokens").accessToken(userId));
    } catch (_) {
      return false;
    }
  };
  const NOT_LINKED = {
    ok: false,
    error: "google_not_linked",
    data: {
      hint:
        "Their Google account is not connected, so the calendar cannot be " +
        "reached. Say that plainly and offer to set it up in Settings — do " +
        "NOT invent what is on their calendar.",
    },
  };

  /** Match an upcoming event by what the user called it. */
  async function findEvent(userId, { title, day }) {
    const gapi = require("../google/api");
    const events = (await gapi.upcomingEvents(userId, { days: 30, max: 50 })) || [];
    const q = String(title || "").trim().toLowerCase();
    let pool = events;
    if (day) {
      const d = String(day).slice(0, 10);
      pool = pool.filter((e) => String(e.start || "").slice(0, 10) === d);
    }
    if (q) {
      const exact = pool.filter((e) => e.title.toLowerCase() === q);
      pool = exact.length ? exact : pool.filter((e) => e.title.toLowerCase().includes(q));
    }
    return pool;
  }

  registry.register({
    name: "list_calendar_events",
    // DECLARED, not discovered. Each of these four used to re-check
    // googleLinked() by hand and return the same NOT_LINKED constant, so
    // the model learned the account was unlinked only by calling the tool
    // and failing. Declaring it means the tool is not offered at all when
    // it cannot work, and limitsBlock() can say why.
    requires: [{ kind: "auth" }, { kind: "integration", id: "google_oauth" }],
    description:
      "The user's actual CALENDAR — meetings and appointments from Google. " +
      "list_reminders covers what they asked to be reminded of; this covers " +
      "what is booked. For 'what does my day look like', 'am I free at 4', " +
      "'what's my schedule tomorrow', check BOTH.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", description: "How many days ahead to look (default 7)." },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      if (!(await googleLinked(ctx.userId))) return NOT_LINKED;
      const gapi = require("../google/api");
      const days = Math.min(Math.max(Number(args.days) || 7, 1), 60);
      const events = await gapi.upcomingEvents(ctx.userId, { days, max: 25 });
      if (events === null) return NOT_LINKED;
      return {
        ok: true,
        data: { events, days },
        speak: events.length ? "" : "Nothing on the calendar for that stretch.",
        note: "Answer ONLY from these entries. An empty list means nothing is booked.",
      };
    },
  });

  registry.register({
    name: "create_calendar_event",
    // DECLARED, not discovered. Each of these four used to re-check
    // googleLinked() by hand and return the same NOT_LINKED constant, so
    // the model learned the account was unlinked only by calling the tool
    // and failing. Declaring it means the tool is not offered at all when
    // it cannot work, and limitsBlock() can say why.
    requires: [{ kind: "auth" }, { kind: "integration", id: "google_oauth" }],
    description:
      "Put a meeting or appointment in the user's Google Calendar. Use for " +
      "'book', 'schedule', 'put in my diary', 'add a meeting'. For something " +
      "they just want to be reminded about, use create_reminder instead.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What the event is called." },
        start: { type: "string", description: "Start, ISO 8601 with the user's offset, e.g. 2026-09-12T16:00:00+05:30." },
        end: { type: "string", description: "End, same format. Defaults to an hour after the start." },
        location: { type: "string" },
        description: { type: "string" },
      },
      required: ["title", "start"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      if (!(await googleLinked(ctx.userId))) return NOT_LINKED;
      // The USER's wall clock, as for reminders (parseUserTime): a bare
      // "16:00" through Date.parse on the UTC server was booked at 9:30 pm.
      const startMs = parseUserTime(args.start, ctx.tzOffsetMin);
      if (startMs === null) {
        return { ok: false, error: "I could not read that start time" };
      }
      const endMs = parseUserTime(args.end, ctx.tzOffsetMin);
      if (args.end && endMs === null) {
        return { ok: false, error: "I could not read that end time" };
      }
      const gapi = require("../google/api");
      let ev;
      try {
        ev = await gapi.createEvent(ctx.userId, {
          title: args.title,
          startMs,
          endMs: endMs !== null ? endMs : startMs + 36e5,
          location: args.location,
          description: args.description,
        });
      } catch (e) {
        return { ok: false, error: String(e.message).slice(0, 160) };
      }
      if (!ev) return NOT_LINKED;
      return { ok: true, data: { event: ev, title: args.title, start: args.start } };
    },
  });

  registry.register({
    name: "update_calendar_event",
    // DECLARED, not discovered. Each of these four used to re-check
    // googleLinked() by hand and return the same NOT_LINKED constant, so
    // the model learned the account was unlinked only by calling the tool
    // and failing. Declaring it means the tool is not offered at all when
    // it cannot work, and limitsBlock() can say why.
    requires: [{ kind: "auth" }, { kind: "integration", id: "google_oauth" }],
    description:
      "Move or change an existing calendar event — 'push the 4 o'clock to 5', " +
      "'rename tomorrow's meeting', 'change where it is'. Identify it by what " +
      "the user calls it; if more than one matches you will be told, and you " +
      "must ask which one rather than picking.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What the event is called, or part of it." },
        day: { type: "string", description: "The event's date as YYYY-MM-DD, to narrow it down." },
        new_title: { type: "string" },
        new_start: { type: "string", description: "New start, ISO 8601 with offset." },
        new_end: { type: "string", description: "New end, ISO 8601 with offset." },
        new_location: { type: "string" },
      },
      required: ["title"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      if (!(await googleLinked(ctx.userId))) return NOT_LINKED;
      const matches = await findEvent(ctx.userId, { title: args.title, day: args.day });
      if (!matches.length) {
        return {
          ok: false,
          error: "no_such_event",
          data: { hint: "Nothing upcoming matches that. Say so; do not invent an event." },
        };
      }
      if (matches.length > 1) {
        return {
          ok: false,
          error: "ambiguous_event",
          data: {
            matches: matches.slice(0, 5),
            hint: "ASK which one. Do NOT change any of them until they say.",
          },
        };
      }
      const ev = matches[0];
      const patch = {};
      if (args.new_title) patch.summary = String(args.new_title).slice(0, 200);
      if (args.new_location) patch.location = String(args.new_location).slice(0, 200);
      // The user's wall clock, as in create_calendar_event.
      const s2 = parseUserTime(args.new_start, ctx.tzOffsetMin) ?? NaN;
      const e2 = parseUserTime(args.new_end, ctx.tzOffsetMin) ?? NaN;
      if ((args.new_start && !Number.isFinite(s2)) || (args.new_end && !Number.isFinite(e2))) {
        return { ok: false, error: "I could not read that new time" };
      }
      if (Number.isFinite(s2)) patch.start = { dateTime: new Date(s2).toISOString() };
      if (Number.isFinite(e2)) patch.end = { dateTime: new Date(e2).toISOString() };
      else if (Number.isFinite(s2)) {
        // Moving the start alone would otherwise leave the old end behind
        // and produce a meeting that ends before it begins.
        const oldLen = ev.end && ev.start
          ? Math.max(Date.parse(ev.end) - Date.parse(ev.start), 0) : 36e5;
        patch.end = { dateTime: new Date(s2 + (oldLen || 36e5)).toISOString() };
      }
      if (!Object.keys(patch).length) {
        return { ok: false, error: "nothing to change — say what should be different" };
      }
      try {
        await require("../google/api").updateEvent(ctx.userId, ev.id, patch);
      } catch (e) {
        return { ok: false, error: String(e.message).slice(0, 160) };
      }
      return { ok: true, data: { was: ev, changed: patch } };
    },
  });

  registry.register({
    name: "delete_calendar_event",
    // DECLARED, not discovered. Each of these four used to re-check
    // googleLinked() by hand and return the same NOT_LINKED constant, so
    // the model learned the account was unlinked only by calling the tool
    // and failing. Declaring it means the tool is not offered at all when
    // it cannot work, and limitsBlock() can say why.
    requires: [{ kind: "auth" }, { kind: "integration", id: "google_oauth" }],
    description:
      "Cancel an event in the user's calendar — 'cancel tomorrow's dentist', " +
      "'drop the 3pm'. Identify it by what they call it. If more than one " +
      "matches you must ask which, never guess: cancelling the wrong meeting " +
      "cannot be undone from here.",
    risk: "high",
    confirmSummary: (a) => `Cancel "${a.title}"${a.day ? ` on ${a.day}` : ""}?`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What the event is called, or part of it." },
        day: { type: "string", description: "The event's date as YYYY-MM-DD, to narrow it down." },
      },
      required: ["title"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      if (!(await googleLinked(ctx.userId))) return NOT_LINKED;
      const matches = await findEvent(ctx.userId, { title: args.title, day: args.day });
      if (!matches.length) {
        return {
          ok: false,
          error: "no_such_event",
          data: { hint: "Nothing upcoming matches that. Say so; do not invent an event." },
        };
      }
      if (matches.length > 1) {
        return {
          ok: false,
          error: "ambiguous_event",
          data: {
            matches: matches.slice(0, 5),
            hint: "ASK which one. Nothing has been cancelled.",
          },
        };
      }
      const ev = matches[0];
      try {
        await require("../google/api").deleteEvent(ctx.userId, ev.id);
      } catch (e) {
        return { ok: false, error: String(e.message).slice(0, 160) };
      }
      return { ok: true, data: { cancelled: ev }, speak: `Cancelled ${ev.title}.` };
    },
  });
};
