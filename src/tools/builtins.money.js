/**
 * BUILT-IN TOOLS: paying by UPI and recharges.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");

module.exports = function register() {
  // PAY BY VOICE (UPI). Owner's pick, 2026-09-23. The assistant NEVER
  // moves money: it opens the user's own UPI app (GPay, PhonePe, Paytm,
  // BHIM…) with the payee, amount and note filled in, and the user
  // approves there with their UPI PIN — that PIN is the confirmation. A
  // person's UPI ID is kept on their people card (clients.upi_id).
  const VPA = /^[a-z0-9][a-z0-9._-]{1,255}@[a-z][a-z0-9]{1,63}$/i;
  const rupees = (n) => Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  async function savedUpi(uid, name) {
    const p = await require("../memory/service").findPerson(uid, name).catch(() => null);
    return p ? { id: p.id, name: p.name, upi: String(p.upi_id || "") } : null;
  }
  async function saveUpi(uid, name, vpa) {
    const mem = require("../memory/service");
    const p = await mem.upsertPerson(uid, { name });
    await require("../db").run(
      `UPDATE clients SET upi_id=$1 WHERE id=$2 AND user_id=$3`, [vpa, p.id, uid]);
    return p;
  }

  registry.register({
    name: "pay_by_upi",
    description:
      "PAY SOMEONE BY UPI — 'pay Ravi 500', 'send 200 rupees to amma for " +
      "groceries', 'GPay 1500 to the electrician'. Opens the user's UPI app " +
      "(GPay / PhonePe / Paytm / BHIM) with payee, amount and note filled " +
      "in; the user approves it there with their UPI PIN. YOU NEVER MOVE " +
      "MONEY: say it is ready to approve with their PIN — never that it is " +
      "paid. Needs the person's UPI ID (name@okaxis, 98xxxxxxxx@ybl…): a " +
      "saved one is used automatically; if none is saved the tool says so " +
      "— ask for it ONCE and call again with upi_id (it is saved for next " +
      "time). Amount in rupees, at most 1,00,000.",
    risk: "medium",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        payee: { type: "string", description: "Who to pay, as the user named them" },
        amount: { type: "number", description: "Amount in rupees" },
        note: { type: "string", description: "What it is for — optional, shown in the UPI app" },
        upi_id: { type: "string", description: "The payee's UPI ID, only if the user just said it" },
      },
      required: ["payee", "amount"],
    },
    confirmSummary: (a) => `Pay ₹${rupees(a.amount)} to ${a.payee} by UPI`,
    async execute(args, ctx) {
      const uid = Number(ctx?.userId || 0);
      if (!uid) return { ok: false, error: "not signed in" };
      const payee = String(args.payee || "").trim().slice(0, 80);
      const amount = Math.round(Number(args.amount) * 100) / 100;
      if (!payee) return { ok: false, error: "who should be paid? ask the user" };
      if (!(amount > 0) || amount > 100000) {
        return { ok: false, error: "amount must be between ₹1 and ₹1,00,000 — ask the user for the amount" };
      }
      let vpa = String(args.upi_id || "").trim().toLowerCase().replace(/\s+/g, "");
      if (vpa) {
        if (!VPA.test(vpa)) {
          return { ok: false, error: `"${vpa}" is not a valid UPI ID — ask the user to repeat it (like name@okaxis)` };
        }
        await saveUpi(uid, payee, vpa).catch(() => {});
      } else {
        const p = await savedUpi(uid, payee);
        vpa = p?.upi || "";
        if (!vpa) {
          return {
            ok: false,
            error: "need_upi_id",
            data: {
              hint: `No UPI ID is saved for ${payee}. Ask the user for ${payee}'s ` +
                `UPI ID (like name@okaxis or their phone number @ybl) in ONE short ` +
                `question, then call pay_by_upi again with upi_id.`,
            },
          };
        }
      }
      const note = String(args.note || "").trim().slice(0, 50);
      const url =
        `upi://pay?pa=${vpa}&pn=${encodeURIComponent(payee)}` +
        `&am=${amount.toFixed(2)}&cu=INR` +
        (note ? `&tn=${encodeURIComponent(note)}` : "");
      return {
        ok: true,
        data: { payee, upi_id: vpa, amount, note },
        deviceAction: { type: "open_url", url },
        speak: `Opening your UPI app — ₹${rupees(amount)} to ${payee}. Check it and approve with your PIN.`,
      };
    },
  });

  registry.register({
    name: "save_upi_id",
    description:
      "Save a person's UPI ID for paying them later — 'Ravi's UPI is " +
      "ravi@okaxis', 'save amma's GPay as 98xxxxxxxx@okicici'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        person: { type: "string", description: "Whose UPI ID it is" },
        upi_id: { type: "string", description: "The UPI ID, e.g. name@okaxis" },
      },
      required: ["person", "upi_id"],
    },
    async execute(args, ctx) {
      const uid = Number(ctx?.userId || 0);
      if (!uid) return { ok: false, error: "not signed in" };
      const vpa = String(args.upi_id || "").trim().toLowerCase().replace(/\s+/g, "");
      if (!VPA.test(vpa)) {
        return { ok: false, error: `"${vpa}" is not a valid UPI ID — ask the user to repeat it` };
      }
      const p = await saveUpi(uid, String(args.person || "").trim(), vpa);
      return { ok: true, data: { person: p.name, upi_id: vpa }, speak: `Saved ${p.name}'s UPI ID.` };
    },
  });

  // MOBILE RECHARGE (2026-10-19, owner: "recharge my Jio phone … suggest a
  // good plan … directly take to the payment app with the less manual").
  // Real plans only (recharge/plans.js); the phone opens the operator's own
  // recharge page with the number (and, for Jio, the plan) filled in, and
  // the user pays there with Google Pay / any UPI app. It never pays.
  registry.register({
    name: "mobile_recharge",
    description:
      "MOBILE RECHARGE — 'recharge my Jio', 'recharge 98xxxxxxxx', 'best Vi " +
      "plan for me', 'recharge amma's phone'. TWO STEPS. 1) Call WITHOUT " +
      "open: it returns REAL current plans (Jio; Vi for a state). Suggest ONE " +
      "that fits (ask what matters if unsure: data, validity, budget) " +
      "and ask 'Shall I open it to pay?'. 2) On yes, call again with " +
      "plan_amount and open=true: the phone opens the operator's recharge page " +
      "with the number filled in (Jio: the plan too, straight to payment); " +
      "they pay there by Google Pay/UPI. YOU NEVER PAY: say it is ready to " +
      "pay, never that it is recharged. NEVER invent a plan or price — quote " +
      "only what this returned. Airtel/BSNL plans cannot be read: say so " +
      "and offer to open their page (open=true). NETWORK: pass operator ONLY " +
      "if the user said it — never guess; leave it out and the tool uses the " +
      "one remembered for that number, or tells you to ask (Jio, Airtel, Vi or BSNL?). " +
      "The number defaults to the user's own; for someone else use " +
      "lookup_person for their number. Vi needs their state or city.",
    risk: "medium",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        operator: {
          type: "string", enum: ["jio", "airtel", "vi", "bsnl"],
          description: "Only when the user named the network; leave out otherwise (never guess)",
        },
        number: { type: "string", description: "10-digit mobile number; leave out for the user's own" },
        plan_amount: { type: "number", description: "Price in rupees of the plan the user agreed to" },
        state: { type: "string", description: "Vi only: their state or city (plans differ by circle)" },
        open: { type: "boolean", description: "true only after the user said yes to opening the payment page" },
      },
      required: [],
    },
    confirmSummary: (a) =>
      `Open the ${String(a.operator || "mobile").toUpperCase()} recharge${a.plan_amount ? ` for ₹${a.plan_amount}` : ""}`,
    async execute(args, ctx) {
      const uid = Number(ctx?.userId || 0);
      if (!uid) return { ok: false, error: "not signed in" };
      const plans = require("../recharge/plans");

      // The number: theirs unless one was given.
      let number = String(args.number || "").replace(/\D/g, "");
      if (!number) {
        const u = await require("../db").one(`SELECT phone_number FROM users WHERE id=$1`, [uid]).catch(() => null);
        number = String(u?.phone_number || "").replace(/\D/g, "");
      }
      number = number.length > 10 ? number.slice(-10) : number;
      if (!/^[6-9]\d{9}$/.test(number)) {
        return { ok: false, error: "need the 10-digit mobile number to recharge — ask the user for it" };
      }
      const last4 = number.slice(-4);

      // The network: what they said now, else what they said before for
      // this number, else ask — never a guess (owner, 2026-10-19).
      const NAMES = { jio: "Jio", airtel: "Airtel", vi: "Vi", bsnl: "BSNL" };
      const numbers = require("../recharge/numbers");
      const known = await numbers.get(uid, number).catch(() => null);
      let op = String(args.operator || "").toLowerCase().trim();
      if (op === "vodafone" || op === "idea") op = "vi";
      if (!NAMES[op]) op = known && NAMES[known.operator] ? known.operator : "";
      if (!op) {
        return {
          ok: false,
          error: `need_operator: ask the user which network the number ending ${last4} is on — Jio, Airtel, Vi or BSNL — in one short question, then call again with operator. Do not guess.`,
        };
      }
      const name = NAMES[op];
      const state = args.state || (known && known.operator === op ? known.circle : null);

      // The plans, where the operator publishes them.
      let list = null;
      let circle = null;
      try {
        if (op === "jio") list = await plans.jioPlans();
        if (op === "vi") {
          circle = plans.viCircle(state);
          if (!circle) {
            return { ok: false, error: "Vi plans differ by state — ask which state or city the number is from, then call again with state" };
          }
          list = await plans.viPlans(circle.code);
        }
      } catch (e) {
        console.error("mobile_recharge plans:", e.message);
        list = null; // the page still opens; no plans are described
      }
      await numbers.set(uid, number, op, circle ? circle.name : null).catch((e) =>
        console.error("mobile_recharge remember:", e.message));
      const amount = Number(args.plan_amount) > 0 ? Math.round(Number(args.plan_amount)) : 0;
      const plan = list && amount ? list.find((p) => p.price === amount) : null;
      if (list && amount && !plan) {
        const near = list.map((p) => p.price).sort((a, b) => Math.abs(a - amount) - Math.abs(b - amount)).slice(0, 4);
        return {
          ok: false,
          error: `${name} has no ₹${amount} plan right now${circle ? ` in ${circle.name}` : ""} — the nearest are ₹${near.join(", ₹")}. Tell the user and ask which one.`,
        };
      }

      // Step 1: what to choose from.
      if (args.open !== true) {
        if (!list) {
          return {
            ok: true,
            data: {
              operator: name, number_ends: last4, plans_available: false,
              hint: `${name}'s plans cannot be read from here. Do NOT describe any ${name} plan or price. ` +
                `Offer to open ${name}'s recharge page to pick and pay; on yes call again with open=true.`,
            },
          };
        }
        return {
          ok: true,
          data: {
            operator: name, number_ends: last4, circle: circle?.name || null,
            plans: plans.shortlist(op, list).map(({ id, rank, ...p }) => p),
            chosen: plan ? (({ id, rank, ...p }) => p)(plan) : null,
            hint: "Suggest ONE plan from these that fits what they said, in a sentence, and ask " +
              "'Shall I open it to pay?'. On yes, call again with plan_amount and open=true.",
          },
        };
      }

      // Step 2: open the pay page.
      if (list && !plan) {
        return { ok: false, error: "which plan? suggest one from the list first, then call with plan_amount" };
      }
      const url = plans.payUrl(op, { number, plan });
      const how = {
        jio: `Opening Jio's recharge for the number ending ${last4} with the ₹${amount} plan — pay there with Google Pay or UPI.`,
        vi: `Opening Vi's ₹${amount} pack — enter the number ending ${last4} there, then pay with Google Pay or UPI.`,
        bsnl: `Opening BSNL's recharge with the number ending ${last4} filled in — pick the plan there and pay.`,
        airtel: `Opening Airtel's recharge page — enter the number ending ${last4}, pick the plan and pay there.`,
      }[op];
      return {
        ok: true,
        data: { operator: name, number_ends: last4, plan: plan ? (({ id, rank, ...p }) => p)(plan) : null, opened: url },
        deviceAction: { type: "open_url", url },
        speak: how,
      };
    },
  });
};
