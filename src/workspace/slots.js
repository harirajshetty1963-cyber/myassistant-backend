/**
 * FIND A TIME (2026-12-21) — "find 30 minutes with Ravi next week".
 *
 * The user's own assistant gets what only the inbound call agent had
 * (check_free_time): their calendar's busy times, turned into three free
 * slots to offer. Spread out on purpose: three slots on three different
 * days (or at least different parts of one day) are a real choice; 10:00,
 * 10:30 and 11:00 are one choice said three times.
 *
 * pickSlots is pure and tested; findSlots reads Google Calendar.
 */
const DAY = 86_400_000;
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
// An all-day event with one of these words blocks the whole day.
const DAY_OFF = /\b(leave|ooo|out of office|holiday|vacation|off|travel(l?ing)?|sick)\b/i;

function minutesOf(hhmm, dflt) {
  const m = HHMM.exec(String(hhmm || "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : dflt;
}

/** Local midnight (epoch ms) of the day `ms` falls on, by the user's clock. */
function localMidnight(ms, tz) {
  const off = tz * 60_000;
  const d = new Date(ms + off);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - off;
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Tue 23 Dec, 4 pm" / "Tue 23 Dec, 4:30 pm" on the user's clock. */
function labelOf(ms, tz) {
  const d = new Date(ms + tz * 60_000);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const time = m ? `${h12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}` : `${h12} ${h < 12 ? "am" : "pm"}`;
  return `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}, ${time}`;
}

/**
 * Three (or `count`) free slots of `durationMin`, inside working hours, on
 * the days given, never in the past, never overlapping `busy` (with a
 * `bufferMin` gap either side), spread across days first.
 *
 * @param {object} o
 * @param {{start:number,end:number}[]} o.busy   epoch-ms intervals
 * @param {number[]} o.days     local midnights to search, in order
 * @param {number} o.tz         minutes east of UTC
 * @param {number} o.durationMin
 * @param {number} [o.fromMin]  working day start, minutes after midnight
 * @param {number} [o.toMin]    working day end
 * @param {number} [o.now]
 * @returns {{start:number,end:number,label:string}[]}
 */
function pickSlots({ busy = [], days, tz = 330, durationMin = 30, fromMin = 600, toMin = 1140,
  now = Date.now(), count = 3, stepMin = 30, bufferMin = 10 }) {
  const dur = durationMin * 60_000;
  const buf = bufferMin * 60_000;
  const free = (s, e) => !busy.some((b) => s < b.end + buf && b.start - buf < e);
  const perDay = days.map((midnight) => {
    const out = [];
    for (let m = fromMin; m + durationMin <= toMin; m += stepMin) {
      const s = midnight + m * 60_000;
      const e = s + dur;
      if (s < now + 30 * 60_000) continue; // not in the past, nor in the next half hour
      if (free(s, e)) out.push({ start: s, end: e });
    }
    return out;
  });
  // Round one: the first free slot of each day. Later rounds: the slot of
  // that day farthest from the ones already taken (afternoon after morning).
  const picked = [];
  for (let round = 0; picked.length < count && round < 4; round++) {
    for (const list of perDay) {
      if (picked.length >= count) break;
      const left = list.filter((x) => !picked.includes(x));
      if (!left.length) continue;
      const mine = picked.filter((p) => list.includes(p));
      const best = !mine.length ? left[0]
        : left.reduce((a, b) => {
          const gap = (x) => Math.min(...mine.map((p) => Math.abs(x.start - p.start)));
          return gap(b) > gap(a) ? b : a;
        });
      if (mine.length && Math.min(...mine.map((p) => Math.abs(best.start - p.start))) < 2 * 3600_000) continue;
      picked.push(best);
    }
  }
  return picked.sort((a, b) => a.start - b.start).map((x) => ({ ...x, label: labelOf(x.start, tz) }));
}

/**
 * The local midnights to search. "today", "tomorrow", a weekday name, a
 * YYYY-MM-DD date, "this week" or "next week"; nothing means the next five
 * working days. Sundays are skipped unless asked for by name or date.
 */
function daysFor(when, tz, now = Date.now()) {
  const today = localMidnight(now, tz);
  const w = String(when || "").trim().toLowerCase();
  const dow = (ms) => new Date(ms + tz * 60_000).getUTCDay();
  const working = (start, n) => {
    const out = [];
    for (let d = start; out.length < n && d < start + 21 * DAY; d += DAY) if (dow(d) !== 0) out.push(d);
    return out;
  };
  if (w === "today") return [today];
  if (w === "tomorrow") return [today + DAY];
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w);
  if (iso) return [Date.UTC(+iso[1], +iso[2] - 1, +iso[3]) - tz * 60_000];
  const names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const named = names.findIndex((n) => w === n || w === n.slice(0, 3));
  if (named >= 0) {
    for (let d = today + DAY; d <= today + 7 * DAY; d += DAY) if (dow(d) === named) return [d];
  }
  if (w === "next week") {
    const toMonday = ((8 - dow(today)) % 7) || 7;
    return working(today + toMonday * DAY, 5);
  }
  if (w === "this week") {
    const out = [];
    for (let d = today; dow(d) !== 0 && out.length < 6; d += DAY) out.push(d);
    return out.length ? out : working(today + DAY, 5);
  }
  return working(today, 5);
}

/** Busy intervals from Google Calendar between `from` and `to`. */
async function busyFromCalendar(userId, from, to, tz) {
  const events = await require("../google/api").upcomingEvents(userId, {
    days: Math.max(1, Math.ceil((to - Date.now()) / DAY) + 1), max: 100,
  });
  if (events === null) return null; // not linked
  const out = [];
  for (const e of events) {
    if (e.allDay) {
      if (!DAY_OFF.test(e.title || "")) continue; // a birthday doesn't block the day
      const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(e.start || ""));
      if (!d) continue;
      const start = Date.UTC(+d[1], +d[2] - 1, +d[3]) - tz * 60_000;
      // Google's end date is the day AFTER the last one (a week's leave).
      const e2 = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(e.end || ""));
      const end = e2 ? Date.UTC(+e2[1], +e2[2] - 1, +e2[3]) - tz * 60_000 : 0;
      out.push({ start, end: Math.max(end, start + DAY) });
      continue;
    }
    const s = Date.parse(e.start), en = Date.parse(e.end);
    if (Number.isFinite(s)) out.push({ start: s, end: Number.isFinite(en) && en > s ? en : s + 3600_000 });
  }
  return out.filter((b) => b.end > from && b.start < to);
}

async function findSlots(userId, { when = "", durationMin = 30, earliest, latest, tz = 330, now = Date.now() } = {}) {
  const days = daysFor(when, tz, now);
  const dur = Math.min(Math.max(Math.round(Number(durationMin) || 30), 15), 240);
  const fromMin = minutesOf(earliest, 600);
  const toMin = Math.max(minutesOf(latest, 1140), fromMin + dur);
  const busy = await busyFromCalendar(userId, days[0], days[days.length - 1] + DAY, tz);
  if (busy === null) return { linked: false, slots: [] };
  const slots = pickSlots({ busy, days, tz, durationMin: dur, fromMin, toMin, now });
  return { linked: true, slots, durationMin: dur };
}

module.exports = { pickSlots, daysFor, findSlots, labelOf, localMidnight };
