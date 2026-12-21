// Plans set by hand in the admin panel (owner, 2026-12-17): an unlimited
// Pro never runs out, is never charged, and unlocks HD/live voice even
// with the wallet switch off; a purchase clears a non-unlimited one.
// No database: the wallet store is replaced by an in-memory fake.
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://x:x@127.0.0.1:1/x";
delete process.env.AI_VOICE;
delete process.env.CREDITS;
const assert = require("assert");
const path = require("path");

const settings = new Map();
const wallets = new Map();
const spent = [];
const fakeStore = {
  async settings() { return settings; },
  async setSetting(k, v) { settings.set(k, JSON.parse(JSON.stringify(v))); },
  async get(uid) {
    return wallets.get(uid) || { user_id: uid, plan: "free", free_used: 0, monthly_left: 0, pack_left: 0, period_end: 0 };
  },
  async spend(uid, credits) { spent.push([uid, credits]); return { ok: true }; },
  async setPlan(uid, plan) { wallets.set(uid, { user_id: uid, plan, free_used: 0, monthly_left: 5000, pack_left: 0, period_end: 0 }); },
};
require.cache[path.resolve(__dirname, "../src/billing/store.js")] = {
  id: "store", filename: "store", loaded: true, exports: fakeStore,
};
const fakeGrowth = { welcome: async () => false, trialHasLive: () => false, onTrial: async () => false };
require.cache[path.resolve(__dirname, "../src/billing/growth.js")] = {
  id: "growth", filename: "growth", loaded: true, exports: fakeGrowth,
};

const service = require("../src/billing/service");
const config = require("../src/ai/config");

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.error("  FAIL " + name + "\n", e); process.exitCode = 1; }
}

(async () => {
  await t("no manual plan, wallet off: free, no premium voice", async () => {
    settings.clear();
    assert.strictEqual((await service.balance(7)).plan.id, "free");
    assert.strictEqual(await config.premiumVoiceFor(7), false);
  });

  await t("unlimited Pro: premium voice with the wallet OFF", async () => {
    await service.setManual(7, { plan: "pro", unlimited: true, note: "client" });
    const b = await service.balance(7);
    assert.strictEqual(b.plan.id, "pro");
    assert.ok(b.total >= service.UNLIMITED);
    assert.strictEqual(await config.premiumVoiceFor(7), true);
  });

  await t("unlimited Pro: never charged, always allowed, under enforce", async () => {
    settings.set("mode", "enforce");
    spent.length = 0;
    assert.strictEqual(await service.charge(7, 999999, "x"), null);
    assert.strictEqual(spent.length, 0);
    assert.strictEqual((await service.allowed(7, "live")).ok, true);
    assert.strictEqual((await service.allowed(7, "image")).ok, true);
    settings.delete("mode");
  });

  await t("unlimited: the spend circuit-breaker never refuses them, even far over every cap", async () => {
    const db = require("../src/db");
    const saved = db.one;
    db.one = async (sql) => (/user_id = \$1/.test(sql) ? { usd: 999, sessions: 99999, verified: true } : { usd: 9999, sessions: 99999 });
    const budget = require("../src/ops/budget");
    budget._reset();
    try {
      assert.strictEqual(await budget.uncapped(7), true);
      await budget.check({ path: "/chat/completions", userId: 7 });
      await budget.check({ path: "/realtime/client_secrets", userId: 7 });
      await budget.check({ path: "/audio/speech", userId: 7 });
      assert.strictEqual(await budget.uncapped(8), false);
      await assert.rejects(budget.check({ path: "/chat/completions", userId: 11 }), (e) => e.code === "budget_exceeded");
    } finally { db.one = saved; budget._reset(); }
  });

  await t("unlimited on a plan row without live voice: still premium voice, still allowed live", async () => {
    await service.setManual(12, { plan: "free", unlimited: true });
    assert.strictEqual(await config.premiumVoiceFor(12), true);
    settings.set("mode", "enforce");
    assert.strictEqual((await service.allowed(12, "live")).ok, true);
    assert.strictEqual((await service.allowed(12, "turn")).ok, true);
    settings.delete("mode");
  });

  await t("credits are the only limit: a Free plan with recharge-pack credits has HD voice and no caps", async () => {
    settings.set("mode", "enforce");
    wallets.set(20, { user_id: 20, plan: "free", free_used: 0, monthly_left: 0, pack_left: 300, period_end: 0 });
    wallets.set(21, { user_id: 21, plan: "free", free_used: 0, monthly_left: 0, pack_left: 0, period_end: 0 });
    wallets.set(22, { user_id: 22, plan: "pro", free_used: 999, monthly_left: 0, pack_left: 0, period_end: 0 });
    const db = require("../src/db");
    const saved = db.one;
    db.one = async (sql) => (/user_id = \$1/.test(sql) ? { usd: 999, sessions: 99999, verified: true } : { usd: 9999, sessions: 99999 });
    const budget = require("../src/ops/budget");
    budget._reset();
    try {
      assert.strictEqual(await config.premiumVoiceFor(20), true, "pack credits: HD voice");
      assert.strictEqual((await service.allowed(20, "live")).ok, true);
      await budget.check({ path: "/audio/speech", userId: 20 }); // over every cap, still served
      await budget.check({ path: "/realtime/client_secrets", userId: 20 });
      assert.strictEqual(await config.premiumVoiceFor(21), false, "free daily credits alone: phone voice");
      assert.strictEqual(await config.premiumVoiceFor(22), false, "paid plan with no credits left: phone voice");
      await assert.rejects(budget.check({ path: "/audio/speech", userId: 21 }), (e) => e.scope === "global");
    } finally { db.one = saved; budget._reset(); settings.delete("mode"); }
  });

  await t("a manual Free plan has no premium voice", async () => {
    await service.setManual(8, { plan: "free" });
    assert.strictEqual(await config.premiumVoiceFor(8), false);
  });

  await t("an unknown plan is refused", async () => {
    await assert.rejects(() => service.setManual(9, { plan: "gold" }));
  });

  await t("a purchase clears a manual plan that is not unlimited, keeps an unlimited one", async () => {
    await service.setManual(10, { plan: "plus", unlimited: false });
    await service.clearManualOnPurchase(10);
    assert.strictEqual(await service.manualFor(10), null);
    await service.clearManualOnPurchase(7);
    assert.ok(await service.manualFor(7));
  });

  await t("removing a manual plan returns to the wallet", async () => {
    await service.setManual(7, {});
    assert.strictEqual(await service.manualFor(7), null);
    assert.strictEqual((await service.balance(7)).plan.id, "free");
  });

  console.log(`manual plans: ${passed} passed`);
})();
