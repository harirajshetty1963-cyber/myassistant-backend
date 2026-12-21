/**
 * INBOX TRIAGE TESTS — `npm run test:inbox` (2026-12-21).
 *
 * Offline: the mailbox and the model are stubbed. Checks the buckets, that
 * an email the model skipped is FYI (never lost), that "drop" is dropped,
 * that a missing mailbox reads as not connected, that a failed model still
 * shows the mail, the cache, and the spoken summary.
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "inbox-test-secret-inbox-test-000001";

const assert = require("assert");
const email = require("../src/services/email");
const gapi = require("../src/google/api");
const T = require("../src/inbox/triage");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  FAIL ${name}\n       ${e && (e.stack || e.message)}`);
    process.exitCode = 1;
  }
}

const ROWS = [
  { uid: "a", from: "Ravi", fromAddr: "ravi@x.in", subject: "Deck for Friday?", snippet: "Can you send it?", unread: true },
  { uid: "b", from: "HDFC Bank", fromAddr: "alerts@hdfc", subject: "Statement ready", snippet: "Your statement" },
  { uid: "c", from: "Promo", fromAddr: "deals@shop", subject: "50% off", snippet: "sale" },
  { uid: "d", from: "Priya", fromAddr: "priya@x.in", subject: "Lunch?", snippet: "Free Thursday?" },
];

(async () => {
  console.log("\ninbox triage");
  await test("buckets: reply, fyi, drop; an email the model skipped is FYI", () => {
    const out = T.bucketize(ROWS, { items: [
      { i: 0, bucket: "reply", why: "Asks for the deck", hint: "Say you'll send it Friday" },
      { i: 1, bucket: "fyi", why: "Bank statement", hint: "" },
      { i: 2, bucket: "drop", why: "Promotion", hint: "" },
      { i: 9, bucket: "reply", why: "out of range", hint: "" },
    ] });
    assert.deepStrictEqual(out.needsReply.map((m) => m.uid), ["a"]);
    assert.strictEqual(out.needsReply[0].hint, "Say you'll send it Friday");
    assert.deepStrictEqual(out.fyi.map((m) => m.uid), ["b", "d"]);
  });

  // Stub the mailbox: Gmail-linked (no IMAP account), four rows, one waiting thread.
  email.listRecent = async () => ROWS;
  email.getAccount = async () => null;
  gapi.awaitingReplies = async () => [
    { threadId: "t2", id: "m2", to: "Bank", toEmail: "rm@bank.in", subject: "Loan papers", snippet: "", sentAt: 200 },
    { threadId: "t1", id: "m1", to: "Sharma ji", toEmail: "s@x.in", subject: "Invoice", snippet: "", sentAt: 100 },
  ];

  await test("triage: buckets, waiting oldest first, and the cache", async () => {
    let asked = 0;
    const ai = async () => { asked++; return { items: [{ i: 0, bucket: "reply", why: "", hint: "" }, { i: 2, bucket: "drop", why: "", hint: "" }] }; };
    const t = await T.triage(1, { ai, force: true, now: 1000 });
    assert.strictEqual(t.connected, true);
    assert.deepStrictEqual(t.needsReply.map((m) => m.uid), ["a"]);
    assert.deepStrictEqual(t.waiting.map((w) => w.to), ["Sharma ji", "Bank"]);
    await T.triage(1, { ai, now: 2000 });
    assert.strictEqual(asked, 1, "served from the cache");
    await T.triage(1, { ai, now: 1000 + 11 * 60_000 });
    assert.strictEqual(asked, 2, "the cache expires after 10 minutes");
  });

  await test("a failing model still shows the important mail, as FYI", async () => {
    const t = await T.triage(2, { ai: async () => { throw new Error("down"); }, force: true });
    assert.strictEqual(t.needsReply.length, 0);
    assert.strictEqual(t.fyi.length, 4);
  });

  await test("no mailbox reads as not connected, with the way to connect", async () => {
    const keep = email.listRecent;
    email.listRecent = async () => { throw { code: "no_account" }; };
    const t = await T.triage(3, { force: true });
    email.listRecent = keep;
    assert.strictEqual(t.connected, false);
    assert.match(T.speakTriage(t), /Hub, tap Email/);
  });

  await test("a failed sent-mail check is said, not hidden", async () => {
    const keep = gapi.awaitingReplies;
    gapi.awaitingReplies = async () => { throw new Error("google api 500"); };
    const t = await T.triage(4, { ai: async () => ({ items: [] }), force: true });
    gapi.awaitingReplies = keep;
    assert.deepStrictEqual(t.failed, ["sent mail"]);
    assert.match(T.speakTriage(t), /couldn't read your sent mail/);
  });

  await test("spoken summary: counts, who, and the longest wait", () => {
    const s = T.speakTriage({
      connected: true, failed: [], fyi: [],
      needsReply: [{ from: "Ravi" }, { from: "Priya" }, { from: "Ravi" }],
      waiting: [{ to: "Sharma ji", subject: "Invoice" }],
    });
    assert.match(s, /^3 emails need your reply, from Ravi and Priya and others\./);
    assert.match(s, /waiting on Sharma ji about "Invoice"/);
  });

  console.log("\nweek in review (spoken)");
  const W = require("../src/proactive/weekReview");
  const none = { calls: 0, messages: 0, emails: 0, events: 0, orders: 0 };
  await test("kept, slipped, handled and coming up", () => {
    const s = W.speakReview({ kept: 3, slipped: ["Send the deck to Ravi", "x"], dueNext: ["Pay rent"],
      actions: { ...none, calls: 2, emails: 1 } });
    assert.strictEqual(s,
      'You kept 3 promises, and 2 slipped, starting with "Send the deck to Ravi". ' +
      "I handled 2 calls and 1 email for you. " +
      'Coming up: 1 promise due this week, the first is "Pay rent".');
  });
  await test("only a slip; and a quiet week", () => {
    assert.strictEqual(W.speakReview({ kept: 0, slipped: ["Call the bank"], dueNext: [], actions: none }),
      '"Call the bank" slipped.');
    assert.match(W.speakReview({ kept: 0, slipped: [], dueNext: [], actions: none }), /quiet week/);
  });
  await test("every counted tool exists", () => {
    require("../src/agents/runtime");
    const live = new Set(require("../src/tools/registry").list().map((t) => t.name));
    const missing = Object.values(W.KINDS).flat().filter((n) => !live.has(n));
    assert.deepStrictEqual(missing, []);
  });

  console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
})().finally(() => setTimeout(() => process.exit(process.exitCode || 0), 50).unref());
