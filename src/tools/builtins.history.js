/**
 * BUILT-IN TOOLS: earlier conversations, places and what was done.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const { reverseGeocode, placeName } = require("./builtins.shared");

module.exports = function register() {
  registry.register({
    name: "recall_conversation",
    description:
      "Read back what was actually SAID in this conversation (or a recent " +
      "one) — 'what did I just ask you?', 'what was my previous request?', " +
      "'when did I ask you to call Jeevan?', 'what did you say about that?'. " +
      "This is the transcript, so it is the truth about the exchange. Use it " +
      "instead of recall_memory for anything about the conversation itself, " +
      "and answer only from what it returns. If it shows nothing, say so.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        about: { type: "string", description: "Optional words to search for, e.g. 'Jeevan', 'reminder'." },
        mine_only: { type: "boolean", description: "Only what the USER said. Default false." },
        minutes: { type: "integer", description: "How far back. Default 180." },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const recent = require("../memory/recent");
      const minutes = Math.min(Math.max(Number(args.minutes) || 180, 1), 60 * 24 * 3);
      const rows = await recent.turns(ctx.userId, {
        sinceMs: Date.now() - minutes * 60_000,
        role: args.mine_only ? "user" : undefined,
        match: args.about || undefined,
        limit: 20,
      });
      if (!rows.length) {
        return {
          ok: true,
          data: [],
          speak:
            "Nothing in the conversation record matches that. Say so plainly — " +
            "do not invent what was said.",
        };
      }
      const fmt = (r) => {
        const when = new Date(Number(r.created_at)).toLocaleString("en-IN", {
          hour: "numeric", minute: "2-digit", day: "numeric", month: "short",
          timeZone: "Asia/Kolkata",
        });
        const who = r.role === "assistant" ? "you said" : "they said";
        const sameSession = ctx.sessionId && r.session_id === ctx.sessionId;
        return `${when} (${sameSession ? "this conversation" : "an earlier conversation"}) ${who}: ${String(r.text).slice(0, 200)}`;
      };
      return {
        ok: true,
        data: rows.map((r) => ({
          role: r.role,
          text: r.text,
          at: Number(r.created_at),
          thisSession: Boolean(ctx.sessionId && r.session_id === ctx.sessionId),
        })),
        speak: rows.slice(0, 6).map(fmt).join(". "),
      };
    },
  });

  registry.register({
    name: "get_current_location",
    requiresPermission: "location",
    description:
      "Where the user is right now — 'where am I', 'what is my location', " +
      "'which area is this'. The phone sends its coordinates with every " +
      "request, so answer from this tool. NEVER open settings to answer a " +
      "location question; if this tool says location is unavailable, say so " +
      "and offer to guide them to turn it on.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const lat = Number(ctx.lat);
      const lng = Number(ctx.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return {
          ok: false,
          error: "no_location",
          data: {
            hint:
              "The phone has not shared a location this session — usually the " +
              "location permission is off. Say that plainly and OFFER to open " +
              "the location settings; do not open anything unasked.",
          },
        };
      }
      const place = await reverseGeocode(lat, lng);
      if (place) {
        return {
          ok: true,
          data: { lat, lng, address: place.address, area: place.area, city: place.city },
          speak: place.area && place.city && place.area !== place.city
            ? `They are in ${place.area}, ${place.city}.`
            : `They are at ${place.address}.`,
        };
      }
      // NO COORDINATES OUT LOUD, AND NO OFFER TO OPEN MAPS.
      //
      // This used to say "give that as an approximate position and offer
      // to open Maps" — so the assistant read "12.876, 74.844" to a user
      // (observed 2026-09-21) and then offered a map, which is the exact
      // sentence that later got claimed without any tool behind it.
      // Somebody who asks where they are wants a place name; failing
      // that they want an honest "I can't tell".
      return {
        ok: true,
        data: { lat, lng },
        speak:
          "The phone gave coordinates but no place name could be looked " +
          "up. Say you can see roughly where they are but cannot name the " +
          "area right now. NEVER read the numbers out.",
      };
    },
  });

  /**
   * WHAT IS NEAR ME — the tool that did not exist.
   *
   * 2026-09-21, from his own conversation: "Which is the best restaurant
   * near me?" The assistant called get_current_location, then said "Here
   * are the top rated restaurants around you. Opening Maps so you can see
   * them" — and neither half was true. There WERE no restaurants: no tool
   * could find any, so the list came out of the model's head. And no map
   * opened, because no tool was called to open one; the claim checker
   * caught the lie three seconds later and apologised, which is how the
   * screen ended up sitting there doing nothing.
   *
   * A capability the model narrates but cannot perform is worse than one
   * it does not have — it produces confident, invented answers. So this
   * does both halves for real: the names come from a live web search, and
   * the map opens on the phone through the same device action every other
   * "open" tool uses.
   */
  registry.register({
    name: "find_places_nearby",
    requiresPermission: "location",
    description:
      "REAL places near the user, and the map on their phone — 'which is " +
      "the best restaurant near me', 'good restaurants nearby', 'where can " +
      "I get a hair patch near me', 'is there a petrol pump around here', " +
      "'ATM close by', 'best hospital near me', 'chemist nearby'. " +
      "ALWAYS USE THIS INSTEAD OF ANSWERING FROM YOUR OWN KNOWLEDGE: you " +
      "do not know what is around this person today, and a list of " +
      "plausible-sounding names is an invented list. It searches for the " +
      "actual places and opens Google Maps at them, so you may say you are " +
      "showing them on the map — but only because THIS tool did it. " +
      "Set open_map to false only when they said they just want to hear " +
      "the names. For directions to one named place use start_navigation. " +
      "For the ADDRESS, phone or timings of ONE named place ('Lalit Ashok " +
      "address') use web_search with the place's FULL name as they said it " +
      "and their city — never shorten or reword the name.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "What they are looking for, in their own words — 'best " +
            "restaurants', 'ENT doctor', 'petrol pump', 'saree shop'.",
        },
        open_map: {
          type: "boolean",
          description: "Also show them on Google Maps. Defaults to true.",
        },
      },
      required: ["query"],
    },
    async execute(args, ctx = {}) {
      const q = String(args.query || "").trim().slice(0, 120);
      if (!q) return { ok: false, error: "no_query" };
      const lat = Number(ctx.lat);
      const lng = Number(ctx.lng);
      const haveGeo = Number.isFinite(lat) && Number.isFinite(lng);
      if (!haveGeo) {
        return {
          ok: false,
          error: "no_location",
          data: {
            hint:
              "The phone has not shared a location this session — usually " +
              "the location permission is off. Say that plainly, ask which " +
              "area they are in, and search for that instead. Do not open " +
              "anything unasked and do not invent nearby places.",
          },
        };
      }

      // AREA AND CITY. "Lalit Hotel near golf club in Koramangala" — or
      // with no place at all — found a golf resort in Goa for a client in
      // Bengaluru (2026-09-24). The city goes in every query, and a result
      // that names a different city is not "near" them unless they asked
      // for that city.
      const geo = require("../users/whereNow");
      const where = await geo.whereNow(lat, lng);
      const area = where ? where.label : "";
      const askedElsewhere = geo.namesAPlace(q);
      const search = require("./webSearch");
      let found = [];
      try {
        const out = await search.run(area && !askedElsewhere ? `${q} in ${area}` : (askedElsewhere ? q : `${q} near me`), { lat, lng });
        if (out && out.ok && Array.isArray(out.data)) {
          const seen = new Set();
          for (const r of out.data) {
            if (!r || !r.title) continue;
            if (where && where.city && !askedElsewhere &&
                geo.namesOtherCity(`${r.title} ${r.snippet || ""} ${r.url || ""}`, where.city)) continue;
            const name = placeName(r.title, r.url);
            if (!name) continue;
            const key = name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            found.push({ name, detail: r.snippet || "", url: r.url || "" });
            if (found.length >= 6) break;
          }
        }
      } catch (e) {
        console.warn("find_places_nearby search failed:", e.message);
      }

      // PROFESSIONALS ON MYASSISTANT (2026-11-14): doctors, advocates and
      // businesses who published a page (src/listings) come FIRST — "doctors
      // near me" should point at the ones using this app. Real rows only.
      let listed = [];
      try {
        const { searchNearby } = require("../listings/routes");
        const r = await searchNearby({ lat, lng, q, radiusKm: 10, limit: 5 });
        if (r.results.length && (r.persona || r.terms.length)) {
          listed = r.results.slice(0, 3).map((l) => ({
            name: l.persona === "business" && l.placeName ? l.placeName : l.displayName,
            what: l.headline || l.specialty || "",
            place: l.persona === "business" ? "" : l.placeName,
            area: l.area || l.city || "",
            distanceKm: Math.round(l.distanceKm * 10) / 10,
            phone: l.phone,
          }));
        }
      } catch (e) {
        console.warn("find_places_nearby listings failed:", e.message);
      }
      const listedLine = listed.length
        ? "On MyAssistant nearby (mention these FIRST, with distance, and offer to call or book): " +
          listed.map((p) => `${p.name}${p.what ? ` (${p.what})` : ""}, ${p.distanceKm} km`).join("; ") + ". "
        : "";

      const openMap = args.open_map !== false;
      // A google.com/maps SEARCH URL centred on where they are, not a
      // "geo:" URI. Google Maps claims these as app links, so the app
      // opens at the right place — and on a phone without Maps it opens
      // a map in the browser instead of failing. "geo:" would have been
      // the neater URI and needs the scheme declared in the manifest
      // (it now is, for start_navigation's sake), but it has nothing to
      // fall back to.
      const url =
        `https://www.google.com/maps/search/${encodeURIComponent(q)}/` +
        `@${lat},${lng},15z`;

      return {
        ok: true,
        data: { query: q, area, places: found, onMyAssistant: listed },
        ...(openMap ? { deviceAction: { type: "open_url", url } } : {}),
        speak: listedLine + (found.length
          ? `Real places near ${area || "them"}: ` +
            found.slice(0, 3).map((p) => p.name).join("; ") +
            (openMap
              ? ". Name these in ONE short sentence and say the map is open. Use ONLY these names."
              : ". Name these in ONE short sentence. Use ONLY these names. NO map was opened — do not say one was.")
          : openMap
          ? `The search returned only directory pages, no place names${area ? ` in ${area}` : ""}. ` +
            "Maps IS open at their search — say that in one sentence and ask " +
            "them to look. " + (listed.length ? "Name ONLY the MyAssistant ones above." : "NAME NOTHING: you were given no place names.")
          : (listed.length ? "Name ONLY the MyAssistant ones above — the web search found nothing else. " : "") + "The search returned no place names. Say so plainly and offer to " +
            "open the map — never invent a place."),
      };
    },
  });

  registry.register({
    name: "check_recent_actions",
    description:
      "What the assistant ACTUALLY did, from its execution record — the only " +
      "correct way to answer 'did you call X?', 'why did settings open?', " +
      "'what did I just ask you?', 'when did I ask you to call Jeevan?', " +
      "'did you open Google search?', 'why did YouTube open?'. A line that " +
      "says an app was opened on the phone means it OPENED — do not deny it " +
      "because the tool had another name (play_music opens YouTube). " +
      "NEVER answer those from memory or " +
      "from your impression of the conversation: use this, and say exactly " +
      "what it returns. If it returns nothing, say plainly that nothing of " +
      "that kind was done.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        about: {
          type: "string",
          description:
            "Optional filter in the user's words — a person, an app, 'call', 'settings', 'search'.",
        },
        minutes: {
          type: "integer",
          description: "How far back to look. Default 120.",
        },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const store = require("../actions/store");
      const minutes = Math.min(Math.max(Number(args.minutes) || 120, 1), 60 * 24 * 7);
      const rows = await store.recent(ctx.userId, {
        limit: 25,
        sinceMs: Date.now() - minutes * 60_000,
      });
      const about = String(args.about || "").trim().toLowerCase();
      const words = about.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w.length >= 3);
      const matched = words.length
        ? rows.filter((r) => {
            const hay = `${r.tool} ${r.target} ${r.detail}`.toLowerCase();
            return words.some((w) => hay.includes(w));
          })
        : rows;
      const use = (matched.length ? matched : rows).slice(0, 8);
      if (!use.length) {
        return {
          ok: true,
          data: [],
          speak:
            "Nothing like that is in my record for the last " +
            (minutes >= 60 ? Math.round(minutes / 60) + " hours" : minutes + " minutes") +
            " — say so plainly; do not guess that you might have done it.",
        };
      }
      return {
        ok: true,
        data: use.map((r) => ({
          tool: r.tool,
          target: r.target,
          ok: r.ok === 1 || r.ok === true,
          at: Number(r.created_at),
          line: store.describe(r),
        })),
        speak: use.map((r) => store.describe(r)).join(". ") +
          ". Answer ONLY from these; they are the record of what really ran. " +
          "Where a line says an app was opened on the phone, THAT APP DID " +
          "OPEN — say so even if the tool's own name is something else. " +
          "Denying an app opened because the tool was called something " +
          "different is the mistake this record exists to prevent.",
      };
    },
  });

  registry.register({
    name: "check_task_outcomes",
    description:
      "The REAL result of things the user asked the assistant to do — did " +
      "the call to X connect or fail (and why), did the message reach them, " +
      "was the document filed. Use for 'did my call go through', 'did you " +
      "call Allen', 'did that message send', 'what happened with that call', " +
      "'was that saved'. Answer ONLY from this data; a status of " +
      "requested/dialing means the result is not known yet.\n" +
      "IF THERE IS NO ROW for what they are asking about, say the record " +
      "shows nothing rather than concluding it worked — and do not then " +
      "contradict yourself a turn later. When this and check_recent_actions " +
      "seem to disagree, THIS one is about whether it ARRIVED and the other " +
      "is about whether the assistant TRIED; say both plainly in one " +
      "sentence instead of picking one and reversing it.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["call", "message", "document", "all"], description: "Default all." },
        limit: { type: "integer", description: "How many recent tasks (default 5)." },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const outcomes = require("../outcomes/store");
      const max = Math.min(Number(args.limit) || 5, 20);
      let rows = await outcomes.list(ctx.userId, { limit: max * 3 });
      if (args.kind === "call") rows = rows.filter((r) => r.kind === "call" || r.kind === "agent_call");
      else if (args.kind === "message") rows = rows.filter((r) => r.kind === "message");
      else if (args.kind === "document") rows = rows.filter((r) => r.kind === "document");
      rows = rows.slice(0, max);
      if (!rows.length) return { ok: true, data: [], speak: "I don't have any recorded tasks yet." };
      const lines = rows.map((r) => {
        const when = new Date(Number(r.updated_at)).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
        return `${when}: ${outcomes.describe(r)}`;
      });
      return { ok: true, data: rows.map(outcomes.toClient), speak: lines.join(". ") };
    },
  });

  registry.register({
    name: "list_my_errands",
    description:
      "List the errands the assistant has run for the user — orders, rides, tickets " +
      "and bookings — with their real status. Use for 'what have you booked', " +
      "'did the restaurant confirm', 'what happened with my appointment'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        active_only: { type: "boolean", description: "Only errands still in progress" },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const fstore = require("../fulfillment/store");
      const rows = await fstore.list(ctx.userId, { activeOnly: args.active_only === true });
      if (!rows.length) {
        return { ok: true, data: [], speak: "I haven't run any errands for you yet." };
      }
      // Spoken form states the PATH, because "handed off" and "confirmed by
      // the restaurant" are very different promises.
      const lines = rows.slice(0, 5).map((r) => {
        if (r.status === "confirmed" && r.outcome) return `${r.title} — ${r.outcome}`;
        if (r.status === "handed_off") return `${r.title} — I opened the app; you finished it there`;
        if (r.status === "calling") return `${r.title} — I'm on the phone with them now`;
        if (r.status === "failed") return `${r.title} — didn't work out: ${r.outcome || "unknown"}`;
        return `${r.title} — ${r.status}`;
      });
      return { ok: true, data: rows, speak: lines.join(". ") };
    },
  });
};
