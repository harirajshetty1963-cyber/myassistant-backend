/**
 * BUILT-IN TOOLS: work: payments, calls, patients and records.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const { safeFetch } = require("../services/safeFetch");
const reminders = require("../reminders/store");
const docs = require("../docs/store");
const people = require("../clients/store");
const { parseUserTime, relative } = require("./builtins.shared");

module.exports = function register() {
  // ---------------- PAYMENT COLLECTION ----------------

  registry.register({
    name: "collect_payment",
    // Hidden without Razorpay keys — there is no link to create.
    available: () => require("../payments/service").enabled(),
    description:
      "Ask someone to PAY the user — creates a real payment link for the " +
      "amount and opens WhatsApp to send it. Use for 'collect 15000 from " +
      "Ravi for the consultation', 'send Priya a payment link for 2500', " +
      "'bill the client'. This requests money coming TO the user; it can " +
      "never send money out.",
    risk: "high",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Who should pay, by name" },
        amount: { type: "number", description: "Amount in rupees" },
        reason: { type: "string", description: "What it's for, e.g. 'the consultation'" },
        phone: { type: "string", description: "Only if the user dictated a number" },
      },
      required: ["from", "amount"],
    },
    confirmSummary: (a) =>
      `Request ₹${Number(a.amount).toLocaleString("en-IN")} from ${a.from}` +
      (a.reason ? ` for ${a.reason}` : "") +
      (a.phone ? `\n${a.phone}` : ""),

    /** Resolve the payer before asking — you approve a person, not a name. */
    async prepare(args, ctx) {
      if (!ctx.userId) return { error: "not signed in" };
      const payments = require("../payments/service");
      if (!payments.enabled()) {
        return { error: "payment collection isn't set up on this server yet (no Razorpay keys)" };
      }
      if (!(Number(args.amount) > 0)) return { error: "I need a valid amount" };
      if (args.phone) return null;

      const { resolveContact } = require("../users/resolve");
      const { match, candidates } = await resolveContact(ctx.userId, args.from);
      if (!match) {
        // Not fatal: a link still works, the user just picks the chat.
        return candidates.length > 1
          ? { error: `several contacts match "${args.from}" — ${candidates.map((c) => c.name).join(", ")}. Ask which one.` }
          : null;
      }
      return { args: { from: match.name, phone: match.phone } };
    },

    async execute(args, ctx) {
      const payments = require("../payments/service");
      const out = await payments.createRequest({
        userId: ctx.userId,
        amountRupees: args.amount,
        payerName: args.from,
        payerPhone: args.phone || null,
        description: args.reason || `Payment to ${ctx.userName || "your assistant's user"}`,
        userName: ctx.userName,
      });
      if (!out.ok) return { ok: false, error: out.error };

      const rupees = Number(out.amountRupees).toLocaleString("en-IN");
      const text =
        `Hi ${args.from}, here's the payment link for ₹${rupees}` +
        (args.reason ? ` for ${args.reason}` : "") + `: ${out.url}`;
      const url = args.phone
        ? `whatsapp://send?phone=${String(args.phone).replace(/[^\d+]/g, "")}&text=${encodeURIComponent(text)}`
        : `whatsapp://send?text=${encodeURIComponent(text)}`;

      await payments.markSent(out.id);

      return {
        ok: true,
        data: { id: out.id, url: out.url, amount: out.amountRupees },
        deviceAction: { type: "open_url", url },
        // The link exists; it has NOT been paid, and it has not even been
        // sent until the user taps send.
        speak:
          `Payment link for ₹${rupees} is ready — tap send and I'll tell you the moment ${args.from} pays.`,
      };
    },
  });

  registry.register({
    name: "check_payments",
    description:
      "Check money the user has asked people for — what's been paid and " +
      "what's still outstanding. Use for 'has Ravi paid', 'what's " +
      "outstanding', 'who still owes me'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["paid", "sent", "created"], description: "Filter" },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const payments = require("../payments/service");
      const rows = await payments.list(ctx.userId, { status: args.status || null, limit: 10 });
      if (!rows.length) {
        return { ok: true, data: [], speak: "No payment requests yet." };
      }
      const lines = rows.slice(0, 5).map((r) => {
        const amt = (Number(r.amount_paise) / 100).toLocaleString("en-IN");
        const who = r.payer_name || "someone";
        return r.status === "paid"
          ? `${who} paid ₹${amt}`
          : `₹${amt} from ${who} still outstanding`;
      });
      const outstanding = rows
        .filter((r) => r.status !== "paid" && r.status !== "cancelled")
        .reduce((n, r) => n + Number(r.amount_paise), 0) / 100;
      return {
        ok: true,
        data: rows,
        speak:
          lines.join(". ") +
          (outstanding > 0 ? `. That's ₹${outstanding.toLocaleString("en-IN")} outstanding.` : ""),
      };
    },
  });

  // ---------------- MEETINGS ----------------

  registry.register({
    name: "recall_meeting",
    description:
      "Recall a recent meeting the assistant captured — what was decided, who " +
      "agreed to what, and the drafted follow-up. Use for 'what did we decide " +
      "in the meeting', 'what came out of the call with Ravi', 'read me the " +
      "follow-up', 'what were my action items'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        about: {
          type: "string",
          description: "Person or topic to match, e.g. 'Ravi', 'the pricing call'. Omit for the latest.",
        },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const svc = require("../meetings/service");
      const all = await svc.list(ctx.userId, { limit: 10 });
      if (!all.length) return { ok: true, data: [], speak: "I haven't captured any meetings yet." };

      const q = String(args.about || "").trim().toLowerCase();
      const m = q
        ? all.find((x) =>
            `${x.title} ${x.participants} ${x.summary}`.toLowerCase().includes(q))
        : all[0];
      if (!m) {
        return { ok: false, error: `no meeting matching "${args.about}" — say so rather than guessing` };
      }

      const mine = m.actions.filter((a) => a.mine);
      const spoken = [
        m.summary,
        m.decisions.length ? `Decided: ${m.decisions.slice(0, 3).join("; ")}.` : null,
        mine.length ? `Your actions: ${mine.map((a) => a.text).join("; ")}.` : null,
      ].filter(Boolean).join(" ");

      return {
        ok: true,
        data: m,
        speak: spoken || "I have the transcript but no clear decisions came out of it.",
      };
    },
  });

  // ---------------- COMMITMENTS ----------------

  registry.register({
    name: "list_my_commitments",
    description:
      "What the user has promised to do and hasn't done yet — things they " +
      "said they'd send, call, file or finish. Use for 'what did I promise', " +
      "'what do I owe people', 'what's pending', 'anything I said I'd do'.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const svc = require("../commitments/service");
      const rows = await svc.list(ctx.userId, { status: "open", limit: 10 });
      if (!rows.length) {
        return { ok: true, data: [], speak: "Nothing outstanding — you're clear." };
      }
      const now = Date.now();
      const lines = rows.slice(0, 6).map((c) => {
        const who = c.owed_to ? ` to ${c.owed_to}` : "";
        if (!c.due_at) return `${c.text}${who}`;
        const overdue = Number(c.due_at) < now;
        return `${c.text}${who} — ${overdue ? "overdue" : "due " + relative(Number(c.due_at), now)}`;
      });
      return {
        ok: true,
        data: rows,
        speak: `${rows.length} open. ` + lines.join(". "),
      };
    },
  });

  registry.register({
    name: "complete_commitment",
    description:
      "Mark something the user promised as done. Use when they say 'I sent " +
      "Ravi the proposal', 'done with the GST filing', 'I called her back'.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "What they finished, e.g. 'the proposal for Ravi'",
        },
      },
      required: ["description"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const svc = require("../commitments/service");
      const done = await svc.complete(ctx.userId, args.description);
      if (!done) {
        return {
          ok: false,
          error: `nothing open matching "${args.description}" — say so rather than pretending it was ticked off`,
        };
      }
      return { ok: true, data: done, speak: `Done — ticked off "${done.text}".` };
    },
  });

  // ---------------- THE PHONE'S OWN CALL LOG ----------------

  // CALLS, CONNECTED. Owner, 2026-09-24: "the calls should be connected —
  // it should report when we have any missed calls, or any info if user
  // asks about calls". Until now the assistant could not see the call log
  // at all, and a client once heard "No … you haven't missed any calls"
  // made up on the spot. The phone reads its own log (it asks for the
  // call-log permission the first time this is needed) and answers the
  // model with ONE [SYSTEM] line — counts, names and times in the owner's
  // clock, five entries at most — so this tool only asks, and its own
  // sentence never states a result.
  const CALL_FILTERS = new Set(["missed", "all", "incoming", "outgoing"]);
  registry.register({
    name: "phone_calls",
    // Build 107 reads the call log (106 shipped before it could); an older
    // app would drop the action
    // after the assistant said it was checking.
    minAppBuild: 107,
    // iPhones do not let any app read the call log.
    requires: [{ kind: "platform", id: "android" }],
    description:
      "THE PHONE'S OWN CALL LOG — missed, received and dialled calls on " +
      "this phone: 'any missed calls?', 'who called me today?', 'did Ravi " +
      "call?', 'when did mom last call', 'show my call history', 'did I call " +
      "the bank this morning?'. Call it AT ONCE: never guess call history, " +
      "and never say they have or have not missed calls before it answers. " +
      "The phone reads the log and answers with a [SYSTEM] line — until then " +
      "say only 'Checking your calls.'; then say what it found in one or two " +
      "short sentences and offer to call back. 'Did YOU call X' is " +
      "check_recent_actions; what was SAID on a call is call_recall.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "string",
          enum: ["missed", "all", "incoming", "outgoing"],
          description:
            "'missed' for missed calls, 'incoming' for who called them, " +
            "'outgoing' for calls they made, 'all' for everything (the default).",
        },
        person: {
          type: "string",
          description:
            "Only when they name someone: the name or number exactly as they said it.",
        },
        since_hours: {
          type: "number",
          description:
            "How far back, in hours. Default 24 (today); 'this week' 168; " +
            "'when did X last call' 720 (the most).",
        },
        limit: { type: "integer", description: "At most this many calls. Default 10." },
      },
    },
    async execute(args) {
      const f = String(args.filter || "").toLowerCase().trim();
      const filter = CALL_FILTERS.has(f) ? f : "all";
      // "my mom" is saved as "Mom"; "anyone" is no filter at all.
      let person = String(args.person || "").replace(/\s+/g, " ").trim()
        .replace(/^(?:my|the)\s+/i, "").slice(0, 60);
      if (/^(?:any ?one|any ?body|some ?one|some ?body|all|everyone|every ?body)$/i.test(person)) person = "";
      const h = Number(args.since_hours);
      const since_hours = Number.isFinite(h) && h > 0 ? Math.min(720, Math.max(1, Math.round(h))) : 24;
      const n = Number(args.limit);
      const limit = Number.isFinite(n) && n >= 1 ? Math.min(50, Math.floor(n)) : 10;
      return {
        ok: true,
        // person is "" when nobody was named: the phone reads "" as no filter.
        deviceAction: { type: "call_log", filter, person, since_hours, limit },
        speak: "Checking your calls.",
        note:
          "The phone is reading its call log now and answers with a [SYSTEM] " +
          "line. Until it does, say only \"Checking your calls.\" — never guess " +
          "who called or whether any calls were missed.",
      };
    },
  });

  /** Shared: resolve a spoken name to exactly one real client, or return a
   *  tool error the model can act on (ask / say nobody matches). */
  async function requireClient(userId, spokenName) {
    const name = String(spokenName || "").trim();
    if (!name) return { err: { ok: false, error: "client_name is required" } };
    const r = await people.resolveByName(userId, name);
    if (r.none) {
      return { err: { ok: false, error: "no_such_client",
        data: { searched: name, hint: "no saved client/patient by that name — nothing was done; offer to add them from the Clients screen" } } };
    }
    if (r.ambiguous) {
      return { err: { ok: false, error: "ambiguous_client",
        data: { candidates: r.ambiguous.map((c) => ({ id: c.id, name: c.name, kind: c.kind })) },
        speak: "Which one do you mean: " + r.ambiguous.map((c) => c.name).join(" or ") + "?" } };
    }
    return { client: r.client };
  }

  registry.register({
    name: "schedule_patient_recall",
    description:
      "Schedule a RECALL / follow-up / next appointment for one of the user's " +
      "clients or patients — 'recall Ramesh in six months for cleaning', " +
      "'Sharma's next hearing is October 3rd', 'call Manish back for review " +
      "next Friday 10am'. The user gets a reminder when it is due, and when " +
      "notify_patient is true the assistant itself PHONES the patient in the " +
      "hours before to remind them (needs the patient's number on their card). " +
      "Default notify_patient to true when the patient has a phone number " +
      "unless the user says otherwise.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        client_name: { type: "string", description: "The patient/client's name as spoken." },
        due_at: { type: "string", description: "ISO-8601 datetime it is due. Resolve relative phrases ('in six months', 'next Friday 10am') yourself; default 10:00 when no time was given." },
        note: { type: "string", description: "What the recall is for, e.g. 'cleaning', 'case hearing', 'review'." },
        notify_patient: { type: "boolean", description: "Assistant phones the patient beforehand. Default true when they have a number." },
      },
      required: ["client_name", "due_at"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const practice = require("../practice/store");
      const { client, err } = await requireClient(ctx.userId, args.client_name);
      if (err) return err;
      const due = parseUserTime(args.due_at, ctx.tzOffsetMin);
      if (!due || due < Date.now() - 60_000) {
        return { ok: false, error: "due_at must be a valid future datetime (ISO-8601)" };
      }
      const hasPhone = Boolean(String(client.phone || "").trim());
      const notify = args.notify_patient !== false && hasPhone;
      const recall = await practice.createRecall(ctx.userId, {
        clientId: client.id,
        note: args.note || "",
        dueAt: due,
        notifyPatient: notify,
      });
      // The professional's own nudge rides the normal reminder pipeline
      // (push + alarm), so recalls never need a second delivery mechanism.
      try {
        const r = await reminders.create(
          ctx.userId,
          `Recall: ${client.name}${args.note ? ` — ${args.note}` : ""}`,
          due
        );
        if (r) await practice.setReminderId(ctx.userId, recall.id, r.id);
      } catch (_) {}
      const when = new Date(due).toLocaleString("en-IN", {
        day: "numeric", month: "short",
        hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata",
      });
      return {
        ok: true,
        data: { recall: practice.recallToClient(recall), client: { id: Number(client.id), name: client.name } },
        speak:
          `Recall for ${client.name} set for ${when}.` +
          (notify ? " I'll phone them beforehand to remind them." :
            args.notify_patient !== false && !hasPhone ? " I can't call them — there's no number on their card." : ""),
      };
    },
  });

  // DOCTORS ONLY: a real slot in the clinic's appointment book (clinic/
  // store.js) — the same book the Clinic screen uses, so a voice booking
  // can never double-book a slot.
  registry.register({
    name: "book_patient_appointment",
    description:
      "PROFESSIONAL users (doctor, advocate, business) only: book a patient or " +
      "client into a specific APPOINTMENT slot — a doctor's visit, an advocate's " +
      "consultation, a business meeting ('book Ramesh tomorrow at 10', 'put Asha in " +
      "at 5:30 today for dressing', 'consultation with Sharma on Friday at 4'). Use " +
      "this instead of schedule_patient_recall when an exact day AND time is named. " +
      "The person gets a reminder call a few hours before when they have a phone " +
      "number on their card.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        client_name: { type: "string", description: "The patient's name as spoken." },
        starts_at: { type: "string", description: "ISO-8601 datetime of the appointment. Resolve relative phrases yourself." },
        reason: { type: "string", description: "Reason for the visit, e.g. 'review', 'dressing'." },
      },
      required: ["client_name", "starts_at"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      // The appointment book is shared by the three professions (the
      // workspace API serves them all, src/clinic/routes.js) — the
      // advocate's "Book Consultation" and the business "Schedule Meeting"
      // tiles book by voice too (owner, 2026-11-23).
      const { personaOf } = require("../users/persona");
      if (!["doctor", "advocate", "business"].includes(await personaOf(ctx.userId))) {
        return { ok: false, error: "appointments are only for doctor, advocate and business profiles" };
      }
      const { client, err } = await requireClient(ctx.userId, args.client_name);
      if (err) return err;
      const when = parseUserTime(args.starts_at, ctx.tzOffsetMin);
      if (!when || when < Date.now() - 60_000) {
        return { ok: false, error: "starts_at must be a valid future datetime (ISO-8601)" };
      }
      const store = require("../clinic/store");
      // Booked exactly as the doctor said, without the free-slot check: a
      // doctor squeezing someone in outside the grid is a deliberate choice.
      const row = await store.createAppointment(ctx.userId, {
        clientId: client.id, patientName: client.name, patientPhone: client.phone || "",
        startsAt: when, reason: args.reason || "", source: "voice",
      });
      const label = new Date(when).toLocaleString("en-IN", {
        weekday: "short", day: "numeric", month: "short",
        hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata",
      });
      const hasPhone = Boolean(String(client.phone || "").trim());
      return {
        ok: true,
        data: { appointment: store.apptShape(row) },
        speak: `${client.name} is booked for ${label}.` +
          (hasPhone ? " I'll call them a few hours before to remind them." : " There's no number on their card, so I can't remind them."),
      };
    },
  });

  registry.register({
    name: "complete_patient_recall",
    description:
      "Mark a client/patient's pending recall as DONE ('Ramesh came in, close " +
      "his recall') or CANCELLED ('cancel Sharma's recall').",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        client_name: { type: "string" },
        cancel: { type: "boolean", description: "true to cancel instead of completing" },
      },
      required: ["client_name"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const practice = require("../practice/store");
      const { client, err } = await requireClient(ctx.userId, args.client_name);
      if (err) return err;
      const next = await practice.nextRecallFor(ctx.userId, client.id);
      if (!next) return { ok: false, error: `${client.name} has no pending recall` };
      await practice.closeRecall(ctx.userId, next.id, args.cancel ? "cancelled" : "done");
      if (next.reminder_id) {
        await reminders.setDone(ctx.userId, Number(next.reminder_id), true).catch(() => {});
      }
      return { ok: true, data: { closed: practice.recallToClient(next) },
        speak: `${client.name}'s recall is ${args.cancel ? "cancelled" : "marked done"}.` };
    },
  });

  registry.register({
    name: "record_patient_payment",
    description:
      "Track money per client/patient — 'Ramesh paid 500' (entry_type paid), " +
      "'Sharma owes 2000 for the filing' / 'bill Manish 1500' (entry_type due). " +
      "Speaks the client's new outstanding balance back.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        client_name: { type: "string" },
        amount: { type: "number", description: "Positive amount in rupees." },
        entry_type: { type: "string", enum: ["paid", "due"], description: "'paid' = they settled money, 'due' = they now owe this much more." },
        note: { type: "string", description: "What it was for, if said." },
      },
      required: ["client_name", "amount", "entry_type"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const practice = require("../practice/store");
      const { client, err } = await requireClient(ctx.userId, args.client_name);
      if (err) return err;
      const row = await practice.addLedger(ctx.userId, {
        clientId: client.id, amount: args.amount, kind: args.entry_type, note: args.note,
      });
      if (!row) return { ok: false, error: "amount must be a positive number" };
      const bal = await practice.balanceOf(ctx.userId, client.id);
      const balLine = bal > 0 ? `They now owe ₹${bal}.` : bal < 0 ? `They are ₹${-bal} in credit.` : "They're fully settled.";
      return { ok: true, data: { client: { id: Number(client.id), name: client.name }, balance: bal },
        speak: `Noted — ${client.name} ${args.entry_type === "paid" ? "paid" : "owes"} ₹${args.amount}. ${balLine}` };
    },
  });

  registry.register({
    name: "check_patient_dues",
    description:
      "Outstanding money across clients/patients — 'who hasn't paid', 'how much " +
      "does Ramesh owe', 'total pending dues'. Answer ONLY from this data.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        client_name: { type: "string", description: "One client's balance; omit for everyone who owes." },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const practice = require("../practice/store");
      if (args.client_name) {
        const { client, err } = await requireClient(ctx.userId, args.client_name);
        if (err) return err;
        const bal = await practice.balanceOf(ctx.userId, client.id);
        return { ok: true, data: { client: client.name, balance: bal },
          speak: bal > 0 ? `${client.name} owes ₹${bal}.` : bal < 0 ? `${client.name} is ₹${-bal} in credit.` : `${client.name} is fully settled.` };
      }
      const rows = await practice.pendingDues(ctx.userId);
      if (!rows.length) return { ok: true, data: [], speak: "Nobody owes you anything right now." };
      const total = Math.round(rows.reduce((a, r) => a + Number(r.balance), 0) * 100) / 100;
      const lines = rows.slice(0, 5).map((r) => `${r.name} ₹${Number(r.balance)}`);
      return { ok: true, data: rows,
        speak: `₹${total} pending across ${rows.length} ${rows.length === 1 ? "person" : "people"}: ${lines.join(", ")}.` };
    },
  });

  registry.register({
    name: "send_patient_document",
    description:
      "Send/share one of a client/patient's filed documents — 'send Ramesh his " +
      "blood report on WhatsApp', 'share Sharma's contract'. Finds the document " +
      "in that person's case file and opens the phone's share sheet with the " +
      "real file attached; the user taps the app/chat to send it. Nothing is " +
      "sent without that tap, so never claim it was sent — say it's ready to send.",
    risk: "medium",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        client_name: { type: "string" },
        description: { type: "string", description: "Which document, in the user's words ('blood report', 'latest x-ray'). Omit for the most recent one." },
      },
      required: ["client_name"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { client, err } = await requireClient(ctx.userId, args.client_name);
      if (err) return err;
      const rows = await people.listClientDocuments(ctx.userId, client.id, 50);
      if (!rows.length) return { ok: false, error: `${client.name} has no documents filed yet` };
      let doc = rows[0];
      const want = String(args.description || "").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ")
        .split(/\s+/).filter((w) => w.length >= 3);
      if (want.length) {
        let best = 0;
        for (const r of rows) {
          const hay = `${r.title} ${r.note} ${r.category} ${r.tags} ${r.summary}`.toLowerCase();
          const hits = want.filter((w) => hay.includes(w)).length;
          if (hits > best) { best = hits; doc = r; }
        }
      }
      const shape = docs.toClient(doc);
      return {
        ok: true,
        data: { client: { id: Number(client.id), name: client.name }, document: shape },
        deviceAction: { type: "share_document", document: shape, client_name: client.name },
        speak: `Here's ${client.name}'s ${shape.title || "document"} — pick the chat to send it.`,
      };
    },
  });

  registry.register({
    name: "record_entry",
    description:
      "Log an entry in the user's own record book — the running accounts and " +
      "tallies they dictate: 'race 1 minus 4.5', 'log 2000 for site expenses', " +
      "'today's collection 15,600'. USE THIS whenever the user dictates a " +
      "figure or result to be KEPT. Never send such a figure to anyone as a " +
      "message. Amount is signed: losses negative, gains positive. Topic " +
      "groups the book ('horse race accounts'); reuse the topic already in use.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Which book, e.g. 'horse race accounts'." },
        label: { type: "string", description: "What this entry is, e.g. 'Race 1'." },
        amount: { type: "number", description: "Signed number: -4.5 for a loss of 4.5." },
        note: { type: "string", description: "Anything extra the user said." },
      },
      required: ["topic"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const records = require("../records/store");
      try {
        const row = await records.add(ctx.userId, args);
        const { total } = await records.list(ctx.userId, { topic: args.topic, limit: 200 });
        const amt = row.amount === null ? null : Number(row.amount);
        return {
          ok: true,
          data: { entry: records.toClient(row), total },
          speak:
            (args.label ? `${args.label}: ` : "") +
            (amt === null ? "noted" : `${amt}`) +
            `. Total ${total}.`,
        };
      } catch (e) {
        return { ok: false, error: String(e.message).slice(0, 160) };
      }
    },
  });

  registry.register({
    name: "amend_last_entry",
    description:
      "Correct the MOST RECENT entry in a record book — 'no, that should be " +
      "minus 4.5', 'change it to 3', 'that was race 2'. Use whenever the user " +
      "corrects a figure they just gave.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Which book. Omit for the newest entry overall." },
        amount: { type: "number" },
        label: { type: "string" },
        note: { type: "string" },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const records = require("../records/store");
      const row = await records.amendLatest(ctx.userId, args);
      if (!row) return { ok: false, error: "no entry to correct" };
      const { total } = await records.list(ctx.userId, { topic: row.topic, limit: 200 });
      return {
        ok: true,
        data: { entry: records.toClient(row), total },
        speak: `Corrected to ${row.amount}. Total ${total}.`,
      };
    },
  });

  registry.register({
    name: "list_entries",
    description:
      "Read back a record book with its total — 'what's my race account', " +
      "'show today's entries', 'how much am I down'. Answer ONLY from what " +
      "this returns. Omit topic to list the books the user keeps.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Which book. Omit to list all books." },
        period: { type: "string", enum: ["today", "week", "month", "all"] },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const records = require("../records/store");
      if (!args.topic) {
        const books = await records.topics(ctx.userId);
        if (!books.length) return { ok: true, data: [], speak: "You have no record books yet." };
        return {
          ok: true,
          data: books,
          speak: books
            .map((b) => `${b.topic}: ${Math.round(Number(b.total) * 100) / 100} over ${b.entries} entries`)
            .join(". "),
        };
      }
      const sinceMs =
        args.period === "today" ? Date.now() - 86400000 :
        args.period === "week" ? Date.now() - 7 * 86400000 :
        args.period === "month" ? Date.now() - 30 * 86400000 : undefined;
      const { rows, total } = await records.list(ctx.userId, { topic: args.topic, sinceMs });
      if (!rows.length) return { ok: true, data: [], speak: `Nothing recorded in ${args.topic} yet.` };
      const lines = rows.slice(0, 10).map((r) =>
        `${r.label || "entry"} ${r.amount === null ? "" : Number(r.amount)}`.trim());
      return {
        ok: true,
        data: { entries: rows.map(records.toClient), total },
        speak: `${lines.join(", ")}. Total ${total}.`,
      };
    },
  });

  registry.register({
    name: "save_web_document",
    description:
      "Download a document from the web INTO the user's documents — a court " +
      "judgment PDF, a form, a report, a METRO OR ROUTE MAP, a timetable, a " +
      "fare chart: 'download that judgment', 'save this PDF', 'download the " +
      "Bangalore metro map'. THIS is what answers a request to download " +
      "something real — never generate_image, which would invent it.\n" +
      "Pass a direct file URL that a web_search actually RETURNED. Do not " +
      "hand-build one: constructed Google Static Maps and similar URLs have " +
      "come back 403 and 404, so search first and use a real result. Only " +
      "real PDFs and images can be saved; if the link is a web page, say so " +
      "and offer to open it instead — never claim a download that did not " +
      "happen.\n" +
      "ACT, DO NOT ASK. Choose the best result yourself and save it. No " +
      "question about which image, which format or whether to proceed, " +
      "and no narration of what you are about to do — one short sentence " +
      "after it is saved is the whole reply.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Direct URL of the PDF or image." },
        title: { type: "string", description: "What to call it." },
        client_name: { type: "string", description: "File it under this client instead of My Documents." },
      },
      required: ["url"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const url = String(args.url || "").trim();
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: "need a full http(s) URL" };
      let buf, mime;
      try {
        const r = await safeFetch(url, {
          headers: { "user-agent": "Mozilla/5.0 (Android) MyAssistant/1.0" },
        }, { timeoutMs: 20000 });
        if (!r.ok) return { ok: false, error: `the site returned ${r.status}` };
        mime = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        const OK = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
        if (!OK.has(mime)) {
          return {
            ok: false,
            error: `that link is a web page (${mime || "unknown type"}), not a downloadable file`,
            data: { hint: "offer to OPEN it with open_webpage instead; do not claim it was saved" },
          };
        }
        // Cap while downloading: arrayBuffer() pulled the whole file into
        // memory before the size check could refuse it.
        const MAX = 18 * 1024 * 1024;
        const reader = r.body.getReader();
        const chunks = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX) {
            try { await reader.cancel(); } catch (_) {}
            return { ok: false, error: "that file is too large to save (18 MB max)" };
          }
          chunks.push(value);
        }
        buf = Buffer.concat(chunks.map(Buffer.from));
        if (!buf.length) return { ok: false, error: "the file came back empty" };
      } catch (e) {
        return { ok: false, error: `could not download it: ${String(e.message).slice(0, 120)}` };
      }
      const docsStore = require("../docs/store");
      const people = require("../clients/store");
      const title = String(args.title || "").trim() || "Downloaded document";
      let row;
      try {
        row = await docsStore.createDocument(ctx.userId, {
          buffer: buf,
          filename: title.replace(/[\\/:*?"<>|]+/g, " ").slice(0, 80) +
            (mime === "application/pdf" ? ".pdf" : ".jpg"),
          mime,
          note: title,
        });
      } catch (e) {
        return { ok: false, error: `could not save it: ${String(e.message).slice(0, 120)}` };
      }
      let filedUnder = null;
      if (args.client_name) {
        const rc = await people.resolveByName(ctx.userId, args.client_name);
        if (rc.client && (await people.linkDocument(ctx.userId, row.id, rc.client.id))) {
          filedUnder = rc.client.name;
        }
      }
      const saved = (await docsStore.getDocument(ctx.userId, row.id)) || row;
      const shape = docsStore.toClient(saved);
      return {
        ok: true,
        data: { document: shape, filedUnder },
        // A DOWNLOAD OPENS THE LIST, NOT THE DOCUMENT.
        //
        // This used to throw the file full-screen over whatever was on
        // the phone — which in the middle of a voice conversation means
        // the conversation disappears behind a PDF nobody asked to read
        // yet (his call, 2026-09-20: "it should not open there itself…
        // open the my documents page, that's enough"). The saved file is
        // the first row there, one tap away.
        deviceAction: { type: "open_app_screen", screen: "documents" },
        speak: filedUnder ? `Saved to ${filedUnder}'s file.` : "Saved to your documents.",
      };
    },
  });
};
