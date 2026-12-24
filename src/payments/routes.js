/**
 * PAYMENT ROUTES.
 *
 * Public (Razorpay calls this — NO app auth, mounted before appAuth):
 *   POST /payments/webhook   -> verified by HMAC over the raw body
 *
 * App-facing (behind appAuth):
 *   GET  /payments           -> the user's collection requests (?status=paid)
 *
 * The webhook is the only unauthenticated write in this module, and it is
 * gated on a signature rather than on obscurity. Without
 * RAZORPAY_WEBHOOK_SECRET it rejects everything: an unverified webhook
 * could mark any invoice paid, and a missed notification is far cheaper
 * than a forged payment.
 */
const express = require("express");
const payments = require("./service");

/* ---------------- PUBLIC WEBHOOK ---------------- */

const webhooks = express.Router();

webhooks.post("/webhook", async (req, res) => {
  const signature = req.get("X-Razorpay-Signature");
  const raw = req.rawBody;

  if (!payments.verifySignature(raw, signature)) {
    // Deliberately terse: do not tell an unauthenticated caller whether the
    // secret is missing, the signature is wrong, or the body was not kept.
    return res.status(400).json({ error: "invalid signature" });
  }

  // THE WORK FIRST, THEN THE ANSWER (2026-12-24). It used to answer 200
  // before doing anything, so a database error or a restart in that moment
  // lost the payment for good: Razorpay resends only what was not accepted.
  // Every step is safe to repeat (one ledger reference per order and refund;
  // a request turns "paid" once), so a failure answers 500 and is resent.
  try {
    const wallet = await require("../billing/service").onWebhook(req.body || {});
    if (wallet) return res.json({ ok: true }); // a recharge of ours: credited (or refused) there
    const row = await payments.applyWebhook(req.body || {});
    if (row) await payments.notifyPaid(row);
    // A paid link that settles an invoice marks it paid + records it in
    // the client's ledger (src/pro/store.js; idempotent on retries).
    // A failure here answers 500, and the resend finishes it.
    const paid = row ? (row.status === "paid" ? row : null) : await payments.alreadyPaid(req.body || {});
    if (paid) await require("../pro/store").onPaymentPaid(paid);
    res.json({ ok: true });
  } catch (e) {
    console.error("payment webhook error:", e.message || e);
    res.status(500).json({ error: "not processed" });
  }
});

/* ---------------- APP-FACING ---------------- */

const router = express.Router();

router.get("/", async (req, res) => {
  const u = Number(req.user?.sub);
  if (!Number.isInteger(u) || u <= 0) {
    return res.status(401).json({ error: "unauthorized" });
  }
  try {
    const rows = await payments.list(u, {
      status: req.query.status ? String(req.query.status) : null,
      limit: Math.min(Math.max(1, Number(req.query.limit) || 20), 200),
    });
    res.json({
      available: payments.enabled(),
      payments: rows.map((r) => ({
        ...r,
        amount: Number(r.amount_paise) / 100,
      })),
    });
  } catch (e) {
    res.status(500).json({ error: "could not read payments" });
  }
});

module.exports = { router, webhooks };
