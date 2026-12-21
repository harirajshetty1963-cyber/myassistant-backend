/**
 * TOOL SELECTION EVAL — `npm run test:relevance` (2026-12-21).
 *
 * A tool that is not offered cannot be called (src/tools/relevance.js), so
 * a selection regression silently removes a capability. This runs ~50 daily
 * life requests in English, Hinglish and Hindi through selectForTurn and
 * checks that the tools each one needs are offered.
 *
 * Offline: no database, no model, no network. `null` from selectForTurn
 * means "the whole catalogue", which offers everything: it passes, but it is
 * the slow path, so the Hinglish cases below must also be lean (trimmed).
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "relevance-test-secret-relevance-0001";

const assert = require("assert");
require("../src/agents/runtime"); // registers the builtins
const registry = require("../src/tools/registry");
const rel = require("../src/tools/relevance");

// [request, tools that must be offered, must the selection be lean?]
const CASES = [
  // Planning the day
  ["plan my day", ["plan_day"], true],
  ["plan my day, I must finish the deck and call the bank", ["plan_day"], true],
  ["re-plan my day, the 3 pm moved", ["plan_day"], true],
  ["how should I spend today", ["plan_day"], true],
  ["what should I work on today", ["plan_day"], true],
  ["aaj ka plan banao", ["plan_day"], true],
  ["din ka plan bana do", ["plan_day"], true],
  ["what's on my schedule tomorrow", ["show_schedule"], false],
  ["what's my day look like", ["daily_brief"], false],
  ["give me my morning brief", ["daily_brief"], false],
  // Calendar and meetings
  ["add a meeting with Ravi tomorrow at 4", ["create_calendar_event"], true],
  ["move my 3 pm meeting to 5", ["update_calendar_event"], true],
  ["what meetings do I have today", ["list_calendar_events"], true],
  ["kal Ravi se milna hai 4 baje", ["create_calendar_event"], true],
  ["prepare me for my next meeting", ["prepare_meeting"], false],
  ["record this meeting", ["record_meeting"], false],
  ["what did we decide in the meeting with the bank", ["recall_meeting"], false],
  // Reminders
  ["remind me to call mom at 6", ["create_reminder"], false],
  ["kal subah 9 baje yaad dilana", ["create_reminder"], true],
  ["mujhe 5 baje yaad dila do dawai leni hai", ["create_reminder"], true],
  ["what are my reminders", ["list_reminders"], false],
  ["set an alarm for 6 am", ["set_alarm"], false],
  ["remind me every Monday to send the report", ["create_reminder"], false],
  // Email
  ["any new mail?", ["email_read"], true],
  ["read my emails from the bank", ["email_read"], true],
  ["reply to Ravi's email saying I'll send it Friday", ["email_reply"], true],
  ["send an email to Priya about the invoice", ["email_send"], true],
  ["mail bhejo Ravi ko", ["email_send"], true],
  ["what needs my reply", ["inbox_triage"], true],
  ["who hasn't replied to me", ["inbox_triage"], true],
  ["sort my inbox", ["inbox_triage"], true],
  ["any follow-ups pending", ["inbox_triage"], true],
  // Promises and follow-ups
  ["what did I promise to people", ["list_my_commitments"], false],
  ["how was my week", ["week_review"], true],
  ["weekly review", ["week_review"], true],
  ["what did you do for me this week", ["week_review"], true],
  ["I sent the deck to Ravi, mark it done", ["complete_commitment"], false],
  // Calls and messages
  ["call Amma", ["place_phone_call"], false],
  ["Ravi ko call karo", ["place_phone_call"], true],
  ["any missed calls?", ["phone_calls"], false],
  ["send a WhatsApp to Ravi that I'm running late", ["send_whatsapp_message"], false],
  ["what did the bank guy say on the call", ["call_recall"], false],
  // Memory
  ["remember that my work hours are 10 to 7", ["remember_fact"], false],
  ["what do you know about me", ["recall_memory"], false],
  // Errands and money
  ["add milk and eggs to my shopping list", ["shopping_list_add"], false],
  ["book a cab to the office", ["book_ride"], false],
  ["recharge my phone", ["mobile_recharge"], false],
  ["which documents are expiring", ["list_expiring_documents"], false],
  // Focus and habits
  ["start a focus session for 30 minutes", ["start_focus"], false],
  ["find time for me to go to the gym", ["plan_day", "list_calendar_events"], false],
  ["find 30 minutes with Ravi next week", ["find_meeting_slots"], true],
  ["when am I free tomorrow for an hour", ["find_meeting_slots"], true],
  ["Ravi se milne ka time nikalo", ["find_meeting_slots"], true],
  // Info
  ["what's the weather tomorrow", ["get_weather"], false],
  ["search for the best laptop under 60000", ["web_search"], false],
  ["find a pharmacy near me", ["find_places_nearby"], false],
  ["translate this into Hindi", ["translator_mode"], false],
];

let passed = 0;
let failed = 0;
const tools = registry.list();
const live = new Set(tools.map((t) => t.name));

console.log(`\ntool selection eval (${tools.length} tools, ${CASES.length} requests)`);
for (const [i, [text, need, lean]] of CASES.entries()) {
  const want = need.filter((n) => live.has(n)); // a tool off in this build is not a miss
  const picked = rel.selectForTurn(tools, text, { sessionId: `relevance-test-${i}` });
  try {
    if (picked) {
      const missing = want.filter((n) => !picked.includes(n));
      assert.ok(!missing.length, `not offered: ${missing.join(", ")}`);
    }
    if (lean) assert.ok(picked, "fell back to the whole catalogue (the slow path)");
    passed++;
    console.log(`  ok  ${text}${picked ? ` (${picked.length})` : " (all)"}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL ${text}\n       ${e.message}`);
  }
}

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
process.exitCode = failed ? 1 : 0;
setTimeout(() => process.exit(process.exitCode), 50).unref();
