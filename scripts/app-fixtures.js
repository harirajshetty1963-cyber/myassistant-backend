/**
 * WHAT THE APP'S SCREENS LOAD, from the real routes (2026-12-25).
 *
 *   DATABASE_URL=postgres://… node scripts/app-fixtures.js ../myassistant-flutter/test/fixtures/screens.json
 *
 * Makes a doctor, an advocate and a business owner with a full day of
 * invented data, asks every address the screens ask, and writes the answers.
 * The app's support_small_phone.dart draws each screen from them, so an answer
 * the app cannot read fails there. Run it again after changing a route's
 * answer. Use a throwaway database: it writes accounts into it.
 */
process.env.TZ = "UTC";
process.env.JWT_SECRET = "app-fixtures-not-a-real-secret";
process.env.MCP_SECRET_KEY = "app-fixtures-box-key";
process.env.NODE_ENV = "test";
process.env.CREDITS = "enforce"; // the wallet, as it will be sold
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || "")) {
  console.error("DATABASE_URL must name a local, throwaway database");
  process.exit(1);
}
const realFetch = global.fetch;
global.fetch = (u, o) =>
  (String(u).startsWith("http://127.0.0.1:") ? realFetch(u, o) : Promise.reject(new Error("no outside requests here")));
const fs = require("fs");
const express = require("express");
// An error inside a route becomes an answer, as in server.js.
const Layer = require("express/lib/router/layer");
Layer.prototype.handle_request = function (req, res, next) {
  const fn = this.handle;
  if (fn.length > 3) return next();
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === "function") r.catch(next);
  } catch (e) { next(e); }
};
const jwt = require("jsonwebtoken");
const db = require("../src/db");

const DAY = 86_400_000, HOUR = 3_600_000;
const NAMES = ["Venkataraghavan Subramaniam", "Priya S", "Mohammed Abdul Rahman Siddiqui", "Lakshmi Narayanan", "Ananya Krishnamurthy-Iyer"];

(async () => {
  await db.init();
  await require("../src/routes/contacts").migrate();
  const { appAuth } = require("../src/middleware/auth");
  const app = express();
  app.use(express.json());
  for (const [at, file] of Object.entries({
    "/chat": ["../src/routes/chatGroups", "../src/routes/chat"], "/profile": ["../src/routes/profile"],
    "/calls": ["../src/routes/calls"], "/google": ["../src/google/routes"], "/meetings": ["../src/meetings/routes"],
    "/reminders": ["../src/reminders/routes"], "/messages": ["../src/routes/messages"], "/brief": ["../src/routes/brief"],
    "/go": ["../src/routes/go"], "/wallet": ["../src/billing/routes"], "/cashback": ["../src/cashback/routes"],
    "/email": ["../src/routes/email"], "/docs": ["../src/routes/docs"], "/avatar-profile": ["../src/routes/avatarProfile"],
    "/shopping": ["../src/shopping/routes"], "/jyotish": ["../src/jyotish/routes"], "/clients": ["../src/routes/clients"],
    "/clinic": ["../src/clinic/routes"], "/workspace": ["../src/workspace/routes"], "/connect": ["../src/connect/routes"],
    "/outcomes": ["../src/routes/outcomes"], "/mcp": ["../src/mcp/routes"], "/phone": ["../src/routes/phone"],
    "/momentum": ["../src/momentum/routes"], "/inbox": ["../src/inbox/routes"], "/contacts": ["../src/routes/contacts"], "/shortcuts": ["../src/routes/shortcuts"],
    "/studio": ["../src/routes/studio"], "/privacy": ["../src/routes/privacy"],
  })) {
    app.use(at, appAuth, ...file.map((f) => { const m = require(f); return m.router || m; }));
  }
  app.get("/tools/calendar/extras", appAuth, (req, res) => require("../src/services/tools/calendarExtras").handler(req, res));
  const listings = require("../src/listings/routes");
  app.use("/listing", appAuth, listings.proRouter);
  app.use("/listings", appAuth, listings.searchRouter);
  app.use((e, _req, res, _next) => res.status(500).json({ error: e.message }));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const now = Date.now();
  const friend = await db.createUser({ email: `friend-${now}@fixtures.test`, name: NAMES[0], gender: "male" });
  const FRIEND_PHONE = "+919845012345";
  await db.run("UPDATE users SET phone_number=NULL WHERE phone_number=$1", [FRIEND_PHONE]);
  await db.run("UPDATE users SET phone_number=$2, phone_verified_at=$3 WHERE id=$1", [friend.id, FRIEND_PHONE, now]);
  const answers = {};
  const troubles = [];
  for (const [persona, profession] of [["doctor", "Doctor"], ["advocate", "Advocate"], ["business", "Business owner"]]) {
    const u = await db.createUser({ email: `${persona}-${now}@fixtures.test`, name: "Dr Meenakshi Sundareswaran", gender: "female" });
    await db.run("UPDATE users SET phone_number=$2, tz_offset_min=330 WHERE id=$1", [u.id, `+9198${String(now + u.id).slice(-8)}`]);
    const token = jwt.sign({ uid: u.id }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });
    const ask = async (method, path, body) => {
      const r = await realFetch(base + path, {
        method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "x-tz-offset": "330" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      if (!r.ok) troubles.push(`${persona} ${method} ${path} ${r.status} ${text.slice(0, 120)}`);
      try { return { ok: r.ok, json: JSON.parse(text) }; } catch (_) { return { ok: false, json: null }; }
    };
    const step = async (what, fn) => { try { return await fn(); } catch (e) { troubles.push(`${persona} ${what}: ${e.message}`); return null; } };

    await ask("PUT", "/profile/details", { persona, profession, name: u.name });
    const ids = [];
    for (const [i, name] of NAMES.entries()) {
      const c = await step("client", () => require("../src/clients/store").createClient(u.id, {
        name, phone: `+9190000000${10 + i}`, email: "a.long.address.for.testing@example.com",
        kind: persona === "doctor" ? "patient" : "client", summary: "Diabetic, on Metformin 500 mg twice daily; allergic to penicillin.", tags: "diabetes, follow-up",
      }));
      if (c) ids.push(Number(c.id));
    }
    await step("note", () => require("../src/clients/store").addNote(u.id, ids[0], "Blood pressure 150/95. Asked to return with a fasting sugar report next week."));
    for (const i of [0, 1, 2]) {
      await ask("POST", "/clinic/appointments", { clientId: ids[i], startsAt: now + (i + 1) * HOUR, reason: "Review of blood sugar reports and medicines", durationMin: 15 });
      await ask("POST", "/clinic/followups", { clientId: ids[i], dueAt: now + (i + 1) * DAY, note: "Fasting sugar and HbA1c" });
      await ask("POST", "/clinic/ledger", { clientId: ids[i], amount: 125000 + i, kind: "due", note: "Consultation" });
    }
    const pro = require("../src/pro/store");
    const kase = await step("case", () => pro.createCase(u.id, { title: "Subramaniam v. Greater Chennai Corporation and others", clientId: ids[0], caseNumber: "W.P. No. 12345 of 2026", court: "High Court of Judicature at Madras, Court Hall 24", oppositeParty: "Greater Chennai Corporation", stage: "Arguments" }));
    if (kase) await step("hearing", () => pro.addHearing(u.id, kase.id, { at: now + 2 * DAY, purpose: "Final arguments on the interim application" }));
    for (const kind of ["invoice", "quote"]) await step(kind, () => pro.createInvoice(u.id, { clientId: ids[0], kind, items: [{ name: "Annual maintenance of the rooftop solar plant", description: "Annual maintenance of the rooftop solar plant", qty: 12, rate: 85000.5, price: 85000.5 }], gstRate: 18, notes: "Payable within 15 days", dueAt: now - DAY }));
    for (const stage of ["new", "won"]) await step("lead", () => pro.createLead(u.id, { name: NAMES[2], company: "Siddiqui Brothers Wholesale Textiles Private Limited", phone: "+919000000012", value: 12500000, stage, nextFollowUp: now + DAY, note: "Wants a quotation for 400 units" }));
    const reminders = require("../src/reminders/store");
    await step("reminder", () => reminders.create(u.id, "Call the laboratory about the pending culture report for Venkataraghavan", now + HOUR));
    await step("reminder", () => reminders.create(u.id, "Renew the clinic insurance", now - DAY));
    for (const status of ["completed", "failed", "requested"]) await step("outcome", () => require("../src/outcomes/store").create(u.id, { kind: "call", target: "Venkataraghavan Subramaniam", detail: "Confirmed the table for eight at 7:30 pm; they will hold it for fifteen minutes.", status, path: "agent" }));
    const meeting = await step("meeting", () => db.one(
      `INSERT INTO meetings (user_id,title,participants,transcript,summary,decisions,actions,follow_up,duration_s,created_at)
       VALUES ($1,'Quarterly review with the hospital administration','Venkataraghavan Subramaniam, Priya S','Priya: We begin.','The board agreed to extend evening hours from January.',$2,$3,'Dear all, thank you for your time today.',3720,$4) RETURNING id`,
      [u.id, JSON.stringify(["Extend evening hours to 9 pm"]), JSON.stringify([{ text: "Send the revised rota", owner: "Priya S", when: "Friday", mine: false }]), now - DAY]));
    await ask("POST", "/shopping/items", { items: [{ name: "Aashirvaad Superior MP whole wheat atta 10 kg", qty: 2 }, { name: "Milk" }] });
    await ask("POST", "/profile/instructions", { instruction: "Always answer in short sentences and mention the patient's age." });
    await ask("POST", "/momentum/habits", { title: "Walk for thirty minutes before the morning clinic" });
    await ask("PUT", "/clinic/profile", { clinicName: "Sri Meenakshi Multispeciality Clinic and Diabetes Centre", fee: 1500, address: "24 North Usman Road, T. Nagar, Chennai" });
    await ask("PUT", "/listing", { displayName: "Dr Meenakshi Sundareswaran", headline: "Diabetologist, 18 years of experience", placeName: "Sri Meenakshi Multispeciality Clinic", address: "24 North Usman Road", area: "T. Nagar", city: "Chennai", pincode: "600017", phone: "+919000000011", about: "Care for diabetes and thyroid conditions.", services: [{ name: "Consultation", price: 1500 }] });
    await step("post", () => require("../src/listings/store").createPost(u.id, { title: "Free sugar testing on Sunday", body: "From 9 am to noon. Please come without breakfast.", days: 7 }));
    await step("request", () => require("../src/listings/store").createRequest(u.id, { name: NAMES[4], phone: "+919000000015", message: "May I come at six in the evening on Friday?", note: "May I come at six in the evening on Friday?" }));
    const group = await ask("POST", "/chat/groups", { name: "Subramaniam family and friends, Chennai", title: "Subramaniam family and friends, Chennai", members: [] });
    const gid = group.json?.group?.id || group.json?.id;

    for (const [i, text] of ["Send the revised quotation for the rooftop solar plant to Siddiqui Brothers", "Call Lakshmi back about the scan", "Return the borrowed stethoscope"].entries()) {
      await step("promise", () => db.run(
        `INSERT INTO commitments (user_id, text, owed_to, due_at, status, source, quote, created_at, updated_at)
         VALUES ($1,$2,$3,$4,'open','conversation','',$5,$5)`, [u.id, text, NAMES[i], i === 2 ? null : now + (i * 2 - 1) * DAY, now]));
    }
    await ask("POST", "/contacts/sync", { contacts: [{ name: NAMES[0], phone: FRIEND_PHONE }, { name: NAMES[4], phone: "+919000000015" }] });
    const mine = (await db.one("SELECT phone_number FROM users WHERE id=$1", [u.id])).phone_number;
    for (const [from, to, text, ago] of [
      [friend.id, mine, "Could we move tomorrow's meeting to half past four? The auditor is running late.", 3 * HOUR],
      [u.id, FRIEND_PHONE, "Yes, half past four works. Please bring the signed copies.", 2 * HOUR],
      [friend.id, mine, "https://www.example.com/a/very/long/link/that/has/no/spaces/in/it/at/all/0123456789012345678901234567890123456789", HOUR],
    ]) {
      await step("message", () => db.run(
        "INSERT INTO agent_messages (from_user_id, to_phone_number, message, created_at) VALUES ($1,$2,$3,$4)", [from, to, text, now - ago]));
    }
    if (gid) await ask("POST", `/chat/groups/${gid}/send`, { text: "Dinner is at eight on Saturday. Please confirm who is coming." });
    const month = new Date(now).toISOString().slice(0, 7).split("-").map(Number);
    const out = {};
    for (const [as, path] of [
      ["/avatar-profile"], ["/brief"], ["/brief/calendar", `/brief/calendar?y=${month[0]}&m=${month[1]}`], ["/calls/analysis"], ["/calls/recent"],
      ["/cashback"], ["/chat/directory"], ["/chat/groups"], ["/chat/groups/1", `/chat/groups/${gid}`], ["/chat/threads"], ["/chat/thread/+919845012345", "/chat/thread/%2B919845012345"], ["/chat/invite"],
      ["/clinic/appointments/upcoming", "/clinic/appointments/upcoming?days=30"], ["/clinic/appointments"], ["/clinic/dues"], ["/clinic/followups"],
      ["/clinic/cases"], ["/clinic/cases/1", kase && `/clinic/cases/${kase.id}`], ["/clinic/invoices", "/clinic/invoices?kind=invoice"], ["/shortcuts"], ["/studio"], ["/privacy/prefs"],
      ["/tools/calendar/extras", `/tools/calendar/extras?from=${new Date(now).toISOString().slice(0, 10)}&to=${new Date(now + 60 * DAY).toISOString().slice(0, 10)}`], ["/clinic/leads"],
      ["/clinic/profile"], ["/clinic/slots"], ["/clinic/today"], ["/clients"], ["/clients/1", `/clients/${ids[0]}`], ["/connect/people"], ["/connect/settings"],
      ["/docs"], ["/email/account"], ["/go"], ["/google/status"], ["/jyotish/profiles"], ["/listing"], ["/listing/posts"], ["/listing/requests"],
      ["/mcp/servers"], ["/meetings"], ["/meetings/1", meeting && `/meetings/${meeting.id}`], ["/messages/unread"], ["/momentum"], ["/outcomes"],
      ["/phone/methods"], ["/profile/full"], ["/profile/instructions"], ["/profile/memories"], ["/profile/notifications"], ["/reminders"],
      ["/shopping"], ["/wallet"], ["/wallet/orders"], ["/workspace"],
    ]) {
      if (path === null) continue;
      const r = await ask("GET", path || as);
      if (r.ok) out[as] = r.json;
    }
    answers[persona] = out;
  }
  fs.writeFileSync(process.argv[2], JSON.stringify({ madeAt: now, answers }, null, 1) + "\n");
  console.log(Object.entries(answers).map(([k, v]) => `${k}: ${Object.keys(v).length} answers`).join(", "));
  // Addresses kept for some professions are meant to refuse the others.
  for (const t of troubles.filter((x) => !x.includes("persona_required"))) console.log("!", t);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
