/** THE DAY'S QUOTE: one line a day, no pictures made (owner, 2026-12-25). */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quote-test-"));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = "test";
delete process.env.QUOTE_CARDS;
// No model, and any picture asked for is a failure.
require("../src/services/ai/openai").ready = () => false;
let pictures = 0;
require("../src/services/imagegen").generateImage = async () => { pictures++; throw new Error("no pictures"); };

const svc = require("../src/quotecards/service");
const { router } = require("../src/routes/quoteCards");

(async () => {
  try {
    await svc.prepare();
    const today = svc.indiaDate();
    const tomorrow = svc.indiaDate(1);
    for (const d of [today, tomorrow]) {
      assert.deepStrictEqual(fs.readdirSync(path.join(dir, "quote-cards", d)), ["day.json"], "only the line is kept");
    }
    console.log("  ok  today's and tomorrow's lines are written, no picture");

    const app = require("express")().use("/quote-cards", router);
    const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}/quote-cards`;
    const a = await (await fetch(`${base}/today`)).json();
    const img = await fetch(`${base}/img/${today}/divine.jpg`);
    server.close();
    server.closeAllConnections();
    assert.strictEqual(a.date, today);
    assert.ok(a.text.length > 5);
    // The app already released reads these: "ready" stops it polling.
    assert.strictEqual(a.status, "ready");
    assert.deepStrictEqual(a.cards, []);
    assert.strictEqual(img.status, 404);
    console.log("  ok  the answer older apps read: a line, ready, no cards");

    const next = await svc.ensureDay(tomorrow);
    assert.notStrictEqual(next.text, a.text);
    assert.strictEqual((await svc.ensureDay(today)).text, a.text);
    console.log("  ok  a new line each day, the same one all day");
    assert.strictEqual(pictures, 0);
    console.log("quote-test: all passed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().then(() => process.exit(0), (e) => { console.error("FAIL", e); process.exit(1); });
