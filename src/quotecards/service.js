/**
 * THE DAY'S QUOTE (2026-10-18).
 *
 * Once per India day the server writes a NEW motivational line (never one
 * already used: the history is kept) and every user gets the same one.
 * Tomorrow's is written today, so midnight never waits.
 *   DATA_DIR/quote-cards/<YYYY-MM-DD>/day.json
 *   DATA_DIR/quote-cards/history.json: every line used, newest last
 *
 * The seven generated pictures a day were removed (owner, 2026-12-25). The
 * answer keeps an empty `cards` list, which older apps read.
 *
 * QUOTE_CARDS=off stops the writing (the route then serves a fallback line).
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(
  process.env.DATA_DIR || path.join(__dirname, "..", "..", "data"),
  "quote-cards"
);

/** The app's own list (lib/core/daily_quotes.dart) — used when the model
 *  cannot write a line, picking one not used yet. */
const FALLBACK = [
  "Do the hard one first. The rest of the day gets easier.",
  "Start before you feel ready — readiness comes from starting.",
  "One hour of real work beats a day of getting ready to work.",
  "The task you keep moving down the list is the one to do now.",
  "Finish something today. Anything.",
  "Send it. A good thing shipped beats a perfect thing waiting.",
  "Decide now. A made decision frees the mind a pending one occupies.",
  "You do not need motivation. You need the first five minutes.",
  "Pick the call you are dreading and make it.",
  "Close one open loop before you open another.",
  "Your future self is watching. Give them something to work with.",
  "Show up today whether you feel like it or not — that is the whole trick.",
  "The work you avoid is usually the work that pays.",
  "Say no to one thing today so you can finish another.",
  "Do it badly, then make it better. Nothing improves in your head.",
  "Two hard hours today are worth ten distracted ones tomorrow.",
  "The day is yours until someone else spends it. Spend it first.",
  "Stop planning it. Open it and begin.",
  "Momentum is built, not found. Build some before lunch.",
  "Answer the message you have been avoiding.",
  "Effort compounds quietly, then all at once.",
  "Do today what your excuses are saving for tomorrow.",
  "Small and finished beats big and imagined.",
  "Discipline is choosing what you want most over what you want now.",
  "Every day you delay, the task grows. Take it while it is small.",
];

function on() {
  return String(process.env.QUOTE_CARDS || "on").toLowerCase() !== "off";
}

/** YYYY-MM-DD for India, offset by `plusDays`. */
function indiaDate(plusDays = 0, now = Date.now()) {
  const d = new Date(now + 5.5 * 3600_000 + plusDays * 86400_000);
  return d.toISOString().slice(0, 10);
}

function dayDir(date) {
  return path.join(ROOT, date);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function history() {
  const h = readJson(path.join(ROOT, "history.json"), []);
  return Array.isArray(h) ? h : [];
}

/** Lower-cased letters only — "Start now." and "start now" are one line. */
function norm(s) {
  return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** A stable small number from a date, to pick a fallback line. */
function dayNumber(date) {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / 86400_000);
}

const SYSTEM =
  "You write one motivational line for the home screen of a personal assistant used by busy " +
  "professionals in India. A motivational line asks for action — start, finish, decide, send, " +
  "do the hard thing first — it is read at 8 a.m. by someone putting their day off. Rules: " +
  "one or two short sentences, 6 to 18 words, plain English, original (not a famous quote, no " +
  "author), no hashtags, no emoji, no exclamation marks, no quotation marks, nothing religious, " +
  "political or about money. Never repeat or closely paraphrase a line in `used`. " +
  'Answer JSON only: {"line": "..."}';

async function writeLine(date, used) {
  try {
    if (!require("../services/ai/openai").ready()) throw new Error("no key");
    const router = require("../services/ai/router");
    const model = router.envModel("QUOTE_MODEL", require("../services/ai/openai").models.fast());
    const { reply } = await router.generateReply(
      [{ role: "user", content: JSON.stringify({ date, used: used.slice(-120) }) }],
      { system: SYSTEM, json: true, model, timeoutMs: 30_000, noRetry: true }
    );
    let line = "";
    try {
      line = String(JSON.parse(String(reply).replace(/^```(json)?|```$/g, "").trim()).line || "");
    } catch (_) {
      line = String(reply || "");
    }
    line = line.replace(/["“”]/g, "").replace(/!/g, ".").replace(/\s+/g, " ").trim();
    if (line && !/[.?…]$/.test(line)) line += ".";
    const words = line.split(" ").length;
    const seen = new Set(used.map(norm));
    if (words >= 5 && words <= 24 && line.length <= 160 && !seen.has(norm(line))) return line;
    console.warn("quote cards: model line rejected —", line.slice(0, 80));
  } catch (e) {
    console.warn("quote cards: model line failed —", String(e.message).slice(0, 120));
  }
  const seen = new Set(used.map(norm));
  const fresh = FALLBACK.filter((l) => !seen.has(norm(l)));
  const pool = fresh.length ? fresh : FALLBACK;
  return pool[dayNumber(date) % pool.length];
}

/** The day's record, writing the line if the day has none yet. */
async function ensureDay(date) {
  const file = path.join(dayDir(date), "day.json");
  const have = readJson(file, null);
  if (have && have.text) return have;
  const h = history();
  const text = await writeLine(date, h.map((e) => e.text));
  const day = {
    date,
    text,
    createdAt: new Date().toISOString(),
  };
  writeJson(file, day);
  writeJson(path.join(ROOT, "history.json"), [...h, { date, text }].slice(-1000));
  return day;
}

/** What the phone shows. */
async function today() {
  const date = indiaDate();
  // Every home screen asks: the day record is read from a short cache
  // (infra/fileCache.js) instead of disk each time.
  let day = require("../infra/fileCache").readJson(path.join(dayDir(date), "day.json"), null, 5000);
  if (!day && on()) {
    try {
      day = await ensureDay(date);
    } catch (e) {
      console.warn("quote cards: no day record —", String(e.message).slice(0, 120));
    }
  }
  if (!day) {
    return { date, text: FALLBACK[dayNumber(date) % FALLBACK.length], status: "off", cards: [] };
  }
  return { date, text: day.text, status: "ready", total: 0, cards: [] };
}

/** Today and tomorrow, so midnight never waits on the model. */
async function prepare() {
  if (!on()) return;
  await ensureDay(indiaDate());
  await ensureDay(indiaDate(1));
}

let timer = null;
function start() {
  if (timer || !on() || process.env.NODE_ENV === "test") return;
  // One replica writes (infra/leader.js); the rest find it made.
  const once = () => require("../infra/leader").exclusive("quotecards.prepare", prepare).catch(() => null);
  setTimeout(once, 60_000).unref();
  timer = setInterval(once, 30 * 60_000);
  timer.unref();
}

module.exports = {
  today, prepare, start, ensureDay, indiaDate, FALLBACK,
  _test: { norm, writeLine, dayNumber },
};
