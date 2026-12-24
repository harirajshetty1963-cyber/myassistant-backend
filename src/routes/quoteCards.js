/**
 * THE DAY'S QUOTE (src/quotecards/service.js).
 *
 *   GET /quote-cards/today   (appAuth) → { date, text, status, total, cards: [] }
 */
const express = require("express");
const svc = require("../quotecards/service");

const router = express.Router();
async function today(req, res) {
  try {
    res.json(await svc.today());
  } catch (e) {
    console.error("quote cards today:", e && (e.stack || e.message));
    res.status(500).json({ error: "error", message: "Unable to load the quote. Please try again." });
  }
}
router.get("/today", today);

module.exports = { router };
