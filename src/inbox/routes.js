/**
 * INBOX TRIAGE ROUTE (behind appAuth, 2026-12-21).
 *
 *   GET /inbox/triage[?force=1] → { connected, needsReply, fyi, waiting, failed, at }
 *
 * The Home card reads this. A build that runs against a server without it
 * gets a 404 and hides the card.
 */
const router = require("express").Router();
const rateLimit = require("express-rate-limit");
const { rateKey } = require("../infra/rateKey");
const { triage } = require("./triage");

// A forced refresh is a model call: a few a minute is plenty for a person.
// Per person, not per address: a mobile network puts many people on one.
const limit = rateLimit({ windowMs: 60_000, max: 6, standardHeaders: true, legacyHeaders: false,
  keyGenerator: rateKey });

router.get("/triage", limit, async (req, res) => {
  const id = Number(req.user?.sub);
  if (!Number.isInteger(id) || id <= 0) return res.status(401).json({ error: "sign in required" });
  try {
    res.json(await triage(id, { force: req.query.force === "1" }));
  } catch (e) {
    console.error("inbox triage:", e.stack || e.message);
    res.status(500).json({ error: "Your inbox could not be sorted. Please try again." });
  }
});

module.exports = router;
