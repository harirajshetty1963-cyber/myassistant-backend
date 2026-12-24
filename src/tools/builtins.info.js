/**
 * BUILT-IN TOOLS: weather, news and money facts.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const weather = require("../services/tools/weather");
const news = require("../services/tools/news");
const currency = require("../services/tools/currency");

module.exports = function register() {
  // ---------------- INFORMATION (low risk) ----------------

  registry.register({
    name: "get_weather",
    description:
      "Current weather and short forecast for a city or the user's area. " +
      "Use whenever the user asks about weather, rain, temperature or what to wear.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        location: {
          type: "string",
          description: "City name. Omit to use the user's current area.",
        },
        unit: {
          type: "string",
          enum: ["c", "f"],
          description: "Temperature unit: celsius or fahrenheit.",
        },
      },
    },
    async execute(args, ctx) {
      if (args.location != null &&
          (typeof args.location !== "string" || !args.location.trim())) {
        return { ok: false, error: "location must be a non-empty string" };
      }
      const unit = args.unit == null ? "c" : args.unit;
      if (unit !== "c" && unit !== "f") {
        return { ok: false, error: "unit must be c or f" };
      }
      // getWeather takes {city, lat, lng}, not a bare string — passing the
      // string made every lookup return null ("weather service returned
      // nothing") since where.city was always undefined. A named city wins;
      // otherwise fall back to the device's coordinates.
      const w = args.location
        ? await weather.getWeather({ city: args.location.trim() })
        : await weather.getWeather({ city: ctx.city, lat: ctx.lat, lng: ctx.lng });
      if (!w) return { ok: false, error: "weather service returned nothing" };
      const fahrenheit = (c) => Math.round(c * 9 / 5 + 32);
      const current = w.current || {};
      const days = Array.isArray(w.days) ? w.days : [];
      const data = unit === "f" ? {
        ...w,
        unit: "f",
        current: {
          ...current,
          tempF: Number.isFinite(current.tempC) ? fahrenheit(current.tempC) : null,
          feelsF: Number.isFinite(current.feelsC) ? fahrenheit(current.feelsC) : null,
        },
        days: days.map((day) => ({
          ...day,
          maxF: Number.isFinite(day.maxC) ? fahrenheit(day.maxC) : null,
          minF: Number.isFinite(day.minC) ? fahrenheit(day.minC) : null,
        })),
      } : { ...w, unit };
      return { ok: true, data, speak: weather.describe(w, unit) };
    },
  });

  // ---------------- LEAVING THE HOUSE ----------------
  //
  // One tool, because the answer to "I'm heading out" is several facts at
  // once and asking for them one at a time is exactly the friction this
  // app exists to remove.
  registry.register({
    name: "going_out_check",
    description:
      "EVERYTHING THEY NEED BEFORE LEAVING, in one go — the user said " +
      "they are going out, heading somewhere, leaving now, stepping out, " +
      "going to the office/airport/hospital, or asked 'do I need an " +
      "umbrella', 'what's it like outside', 'am I okay to head out'.\n" +
      "Returns the hour-by-hour weather for the next several hours (not a " +
      "daily summary — whether it rains WHILE THEY ARE OUT is the whole " +
      "question), the exact rain window if there is one, heat, UV and " +
      "wind, their phone's charge, and what is still on their calendar " +
      "today.\n" +
      "ANSWER IT IN ONE BREATH AND DO NOT ASK ANYTHING BACK. Lead with " +
      "what changes their behaviour — take an umbrella, charge the phone, " +
      "you have 40 minutes before your meeting — then stop. No lists, no " +
      "'would you like me to…', no reading out every number you were " +
      "given. If nothing needs acting on, say so in one short sentence.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        hours: {
          type: "integer",
          description: "How long they will be out, in hours. Default 6.",
        },
        city: {
          type: "string",
          description:
            "Only when they named somewhere other than where they are.",
        },
      },
    },
    async execute(args, ctx) {
      const hours = Math.min(Math.max(Number(args.hours) || 6, 1), 12);
      const where = args.city
        ? { city: String(args.city).slice(0, 60) }
        : { lat: ctx.lat, lng: ctx.lng };
      if (!args.city && !Number.isFinite(ctx.lat)) {
        return {
          ok: false,
          error:
            "location is off, so the weather can't be checked — ask which " +
            "city they are in, or tell them to turn location on",
        };
      }

      const weather = require("../services/tools/weather");
      const out = { advice: [] };

      let wx = null;
      try {
        wx = await weather.hourlyOutlook(where, hours);
      } catch (_) {}
      if (wx) {
        out.weather = {
          place: wx.label,
          now: `${Math.round(wx.nowC)}°C, ${wx.condition}`,
          feelsC: Math.round(wx.feelsC),
          rainWindow: wx.rainWindow,
          maxUv: wx.maxUv,
          maxWindKmh: Math.round(wx.maxWindKmh),
          byHour: wx.hours.map((h) => ({
            hour: `${String(h.hour).padStart(2, "0")}:00`,
            tempC: Math.round(h.tempC),
            rainChance: h.rainChance,
            condition: h.condition,
          })),
        };
        // ONLY THINGS THAT CHANGE WHAT THEY DO.
        if (wx.rainWindow) {
          out.advice.push(
            `Take an umbrella — ${wx.rainWindow.peak}% rain between ` +
              `${wx.rainWindow.from} and ${wx.rainWindow.to}.`
          );
        }
        if (wx.maxUv >= 7) out.advice.push("Strong sun — sunscreen or a cap.");
        if (wx.maxWindKmh >= 35) out.advice.push(`Windy, up to ${Math.round(wx.maxWindKmh)} km/h.`);
        if (Number.isFinite(wx.feelsC)) {
          if (wx.feelsC >= 36) out.advice.push(`Feels like ${Math.round(wx.feelsC)}°C — carry water.`);
          else if (wx.feelsC <= 14) out.advice.push(`Feels like ${Math.round(wx.feelsC)}°C — take a jacket.`);
        }
      }

      // PHONE CHARGE. Sent by the app with the turn; absent on older
      // builds, and a missing number is simply left out rather than
      // guessed at.
      const pct = Number(ctx.batteryPct);
      if (Number.isFinite(pct) && pct >= 0) {
        out.battery = { percent: Math.round(pct), charging: ctx.batteryCharging === true };
        if (pct <= 30 && ctx.batteryCharging !== true) {
          out.advice.push(`Phone is at ${Math.round(pct)}% — charge it or take a power bank.`);
        }
      }

      // WHAT THEY STILL HAVE TODAY, so "when do I need to be back" is
      // answered before it is asked.
      try {
        // The same check every other Google-backed tool uses — there is
        // no google_accounts table, the tokens live in google_tokens and
        // this helper is the one place that knows it.
        const linked = await require("../google/tokens").isConnected(ctx.userId);
        if (linked) {
          const gapi = require("../google/api");
          const events = await gapi.upcomingEvents(ctx.userId, { days: 1, max: 10 });
          const tz = Number.isFinite(ctx.tzOffsetMin) ? ctx.tzOffsetMin : 330;
          const endOfDay = (() => {
            const local = new Date(Date.now() + tz * 60_000);
            return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - tz * 60_000;
          })();
          const left = (events || [])
            .filter((e) => {
              const t = Date.parse(e.start || e.startTime || "");
              return Number.isFinite(t) && t >= Date.now() && t < endOfDay;
            })
            .slice(0, 4)
            .map((e) => ({
              title: String(e.summary || e.title || "Event").slice(0, 80),
              at: e.start || e.startTime,
            }));
          if (left.length) {
            out.calendarToday = left;
            const next = left[0];
            const mins = Math.round((Date.parse(next.at) - Date.now()) / 60000);
            if (mins > 0 && mins <= 120) {
              out.advice.push(`${next.title} in ${mins} minutes.`);
            }
          }
        }
      } catch (_) {}

      return {
        ok: true,
        data: out,
        note:
          "Say only what changes their behaviour, in one or two sentences. " +
          "Do not read the hourly table aloud and do not ask a follow-up.",
      };
    },
  });

  registry.register({
    name: "get_news",
    description:
      "Latest news headlines, optionally about a topic, company or person. " +
      "Use for anything current: today's news, what's happening with X.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: "Subject to search, e.g. 'NVIDIA'. Omit for top headlines.",
        },
      },
    },
    async execute(args, ctx) {
      // Ask for the whole page, not six: freshFor picks what this user has
      // not been read yet. Asked twice, the second answer used to be the
      // identical six headlines from cache — the same BRICS story, again.
      const items = await news.getHeadlines({ topic: args.topic, max: 12 });
      if (!items || !items.length) {
        return { ok: false, error: "no headlines found" };
      }
      const fresh = news.freshFor(ctx && ctx.userId, items, 6);
      return { ok: true, data: fresh, speak: news.describe(fresh, args.topic) };
    },
  });

  registry.register({
    name: "daily_brief",
    description:
      "The user's brief for today: agenda (reminders and calendar meetings), " +
      "open promises they made, unread messages from other people's " +
      "assistants, and the weather. Use when they ask for their brief, " +
      "'what's my day look like', 'what's on my plate', 'catch me up', or " +
      "'anything I'm missing?'.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const uid = Number(ctx.userId);
      if (!Number.isInteger(uid) || uid <= 0) {
        return { ok: false, error: "not signed in" };
      }
      const { buildBrief, speakBrief } = require("../services/brief");
      const b = await buildBrief(uid, {
        lat: ctx.lat,
        lng: ctx.lng,
        tzOffsetMin: ctx.tzOffsetMin,
      });
      // Unread messages are other people's words, read out verbatim: the
      // same prompt-injection gate as an email (registry.js).
      return { ok: true, data: b, speak: speakBrief(b),
        ...(b.messages && b.messages.length ? { untrusted: true } : {}) };
    },
  });

  registry.register({
    name: "convert_currency",
    description: "Convert an amount between currencies at the current rate.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "number", description: "Amount to convert" },
        from: { type: "string", description: "3-letter code, e.g. USD" },
        to: { type: "string", description: "3-letter code, e.g. INR" },
      },
      required: ["amount", "from", "to"],
    },
    async execute(args) {
      const from = currency.codeOf(args.from) || String(args.from || "").toUpperCase();
      const to = currency.codeOf(args.to) || String(args.to || "").toUpperCase();
      let rate = 0;
      try {
        rate = await currency.getRate(from, to);
      } catch (e) {
        // "fx 404" told the model nothing it could act on, and the turn
        // just failed. Say it plainly, and point at the way that works.
        console.warn("convert_currency:", e.message);
      }
      if (!rate) {
        return {
          ok: false,
          error: `I can't get a live rate for ${from} to ${to} right now`,
          data: {
            hint:
              "Tell the user plainly that you can't get a live rate for that " +
              "currency, and offer to look it up on the web (web_search).",
          },
        };
      }
      const value = args.amount * rate;
      return {
        ok: true,
        data: { rate, value },
        speak: `${args.amount} ${from} is about ${value.toFixed(2)} ${to}.`,
      };
    },
  });
};
