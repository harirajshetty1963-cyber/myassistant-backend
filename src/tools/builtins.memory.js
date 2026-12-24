/**
 * BUILT-IN TOOLS: what the assistant remembers.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const memory = require("../agents/memory");
const { parseUserTime, addressCard, addressSpeech } = require("./builtins.shared");

module.exports = function register() {
  // ---------------- MEMORY ----------------

  registry.register({
    name: "remember_fact",
    description:
      "Store a durable fact about the user or their life so it is remembered " +
      "in future conversations (preferences, goals, family, work, important dates). " +
      "NOT for a person's address — 'X's address is…', 'X lives at…' (house, " +
      "office, shop) go to remember_address, and 'what's X's address' is show_address.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        fact: { type: "string", description: "The fact, in third person: 'prefers Kannada'" },
        about: { type: "string", description: "Person this fact concerns, if any" },
        kind: {
          type: "string", enum: ["fact", "goal", "preference"],
          description: "goal = something they are working towards; preference = how they like things done; fact = anything else",
        },
        importance: { type: "integer", description: "1-5, default 3" },
      },
      required: ["fact"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      let subjectType = "", subjectId = null;
      if (args.about) {
        const p = await mem.findPerson(ctx.userId, args.about);
        if (p) { subjectType = "person"; subjectId = p.id; }
      }
      const row = await mem.remember(ctx.userId, {
        fact: args.fact,
        importance: args.importance || 3,
        kind: require("../agents/memory").cleanKind(args.kind),
        subjectType, subjectId,
      });
      // An update replaces what it updates (2026-10-18) — after the reply,
      // so the answer does not wait on it.
      require("../agents/memory").supersede(ctx.userId, args.fact, row && row.id);
      return { ok: true, data: { saved: args.fact }, speak: "I'll remember that." };
    },
  });

  registry.register({
    name: "recall_memory",
    description:
      "Look up what is remembered about the user or a topic. Use when asked " +
      "'what do you know about me', 'what did I tell you about X', or when " +
      "personal context would improve the answer." +
      " SCOPE: durable facts about the user's life only. NEVER use it " +
      "for what happened in this conversation or for what you did — " +
      "'what did I just ask', 'when did I ask you to call X', 'did you " +
      "open that' are answered by check_recent_actions or by reading the " +
      "conversation in front of you, never by recalling memory.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "What to recall about" } },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      // SEC-H4: a fact from someone else's words (a notification) read
      // back here taints the turn, so the prompt-injection gate applies.
      const unconfirmed = (rows) => {
        const list = Array.isArray(rows) ? rows : rows && Array.isArray(rows.facts) ? rows.facts : [];
        return list.some((r) => r && (r.unconfirmed === true ||
          (r.source != null && !require("../memory/provenance").isTrustedRow(r))));
      };
      if (args.query) {
        const r = await mem.search(ctx.userId, args.query);
        return { ok: true, data: r, ...(unconfirmed(r) ? { untrusted: true } : {}) };
      }
      const list = await memory.listMemories(ctx.userId);
      return { ok: true, data: list, ...(unconfirmed(list) ? { untrusted: true } : {}) };
    },
  });

  registry.register({
    name: "end_conversation",
    description:
      "The user is ENDING the conversation — 'bye', 'goodbye', 'ok bye', " +
      "'that's all', 'we're done', 'stop', 'thanks, bye', 'ಸಾಕು', 'बस', " +
      "'ok thank you' as a clear sign-off. Call this IMMEDIATELY and say " +
      "AT MOST a three-word farewell in their language ('Goodbye!', " +
      "'ಸರಿ, ಬೈ!'). Never continue the conversation after it, never ask " +
      "'anything else?', never summarise. The screen closes itself.",
    risk: "low",
    deviceAction: true,
    inputSchema: { type: "object", properties: {} },
    async execute() {
      return {
        ok: true,
        deviceAction: { type: "end_conversation" },
        speak: "Goodbye!",
      };
    },
  });

  // NOT SPOKEN TO — SAY NOTHING. Owner, 2026-09-24: the client spoke Tulu
  // with someone in the room and the assistant answered them ("No … you
  // haven't missed any calls"). Speech that is not addressed to the
  // assistant gets this call and no reply at all; the live proxy drops
  // whatever the model would have said for the rest of that turn.
  registry.register({
    name: "stay_silent",
    description:
      "Call this INSTEAD OF REPLYING when what you heard was NOT said to " +
      "you: people talking to each other, the user talking to someone else " +
      "in the room or on a phone call, a TV, radio or video, background " +
      "chatter, or a conversation in another language that is clearly not " +
      "a request to you. Say NOTHING — not 'okay', not a question. When in " +
      "doubt whether something was meant for you, stay silent; the user " +
      "will say it again, to you.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute() {
      return { ok: true, silent: true, speak: "" };
    },
  });

  // FEEDBACK TO THE DEVELOPER. Owner's brief, 2026-09-23: the assistant
  // should be able to tell the developer how to improve the app, and it
  // should appear in the admin panel (Feedback). No `speak`: the model
  // decides whether to mention it — only when the user asked it to pass
  // something on (see agents/owner.js).
  registry.register({
    name: "send_developer_feedback",
    description:
      "Send feedback about THIS APP to its developer — it lands in the " +
      "developer's admin panel. Call it when the user is unhappy with you " +
      "or the app ('this is useless', 'why can't you…'), reports a bug or " +
      "something that did not work, asks for a feature or suggestion the " +
      "app does not have, or says 'tell the developer', 'send feedback', " +
      "'report this' — and when YOU could not do what they asked because " +
      "the app lacks it. Write a specific summary a developer can act on: " +
      "what they tried, what happened, what they wanted. Call it alongside " +
      "your answer; mention it only if they asked you to pass it on. " +
      "REQUESTS TO CHANGE THE APP are the main use: 'I want the app to…', " +
      "'can you add/change…', 'it would be better if…', 'make the text " +
      "bigger', 'this screen should…' → kind feature or improvement, " +
      "user_asked true, and tell them in ONE line that it is with the " +
      "developer and they will be told when it ships. Ask ONE question " +
      "first only if the request is too vague to act on.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["bug", "feature", "complaint", "improvement", "praise"],
          description:
            "bug = something broke; feature = something the app cannot do " +
            "yet; complaint = they are unhappy with how it behaved; " +
            "improvement = it works but could be better; praise = they " +
            "loved something.",
        },
        summary: {
          type: "string",
          description:
            "One line a developer can act on, e.g. \"'Open Swiggy' opened " +
            "the website instead of the app\".",
        },
        details: {
          type: "string",
          description:
            "What they asked, what happened, what they expected. Optional.",
        },
        user_words: {
          type: "string",
          description: "Their own words, if worth quoting. Optional.",
        },
        user_asked: {
          type: "boolean",
          description:
            "true ONLY when the user themselves asked you to tell the " +
            "developer or send feedback. false when you are filing it on " +
            "your own because they sounded unhappy.",
        },
      },
      required: ["summary"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      // "Help improve the assistant" is off: nothing is filed quietly. What
      // they explicitly asked to pass on still goes (users/helpImprove.js).
      const userAsked = args.user_asked === true;
      if (!userAsked && !(await require("../users/helpImprove").effective(ctx.userId).catch(() => false))) {
        return {
          ok: false,
          error: "help_improve_off",
          note:
            "Not filed: this person turned off Help improve. Say nothing about " +
            "feedback unless they asked; if they want it passed on, ask and call " +
            "again with user_asked true.",
        };
      }
      // What they were doing when they said it, so the developer can
      // reproduce it without asking: their words, the build, the device.
      const where = [
        ctx.userText ? `Said: "${String(ctx.userText).slice(0, 300)}"` : "",
        ctx.appBuild ? `build ${ctx.appBuild}` : "",
        ctx.platform ? String(ctx.platform) : "",
        ctx.lang ? `lang ${ctx.lang}` : "",
      ].filter(Boolean).join(" · ");
      const r = await require("../feedback/store").add(ctx.userId, {
        userAsked,
        kind: args.kind,
        summary: args.summary,
        details: [String(args.details || "").trim(), where].filter(Boolean).join("\n"),
        userWords: args.user_words,
        source: ctx.source || "text",
        appBuild: ctx.appBuild,
      });
      if (!r.ok) return { ok: false, error: r.error };
      return {
        ok: true,
        data: { sent: true, duplicate: r.duplicate },
        note: userAsked
          ? "Filed. Tell them in one line: it's with the developer and they'll be told when it ships. Never promise a date."
          : "Filed quietly. Say nothing about it.",
      };
    },
  });

  // "What happened to what I asked for?" — their own requests and where
  // each one stands (2026-10-01, the loop's other half).
  registry.register({
    name: "check_my_requests",
    description:
      "Show the user THEIR OWN requests and reports to the app's developer " +
      "and where each stands — waiting, seen, or done in which update. Use " +
      "for 'what happened to my request', 'did you tell the developer', " +
      "'is the thing I asked for done'. Never for anyone else's feedback.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const rows = await require("../feedback/store").forUser(ctx.userId, 10);
      const words = (r) =>
        r.status === "done"
          ? `done${r.resolved_build ? ` in update ${r.resolved_build}` : ""}${r.resolved_note ? ` — ${r.resolved_note}` : ""}`
          : r.status === "seen" ? "seen by the developer, not done yet" : "waiting for the developer";
      return {
        ok: true,
        data: { requests: rows.map((r) => ({ id: r.id, kind: r.kind, summary: r.summary, status: words(r), when: r.created_at })) },
        speak: rows.length ? "" : "You haven't asked me to pass anything to the developer yet.",
        note: "Read the status words as given; never invent a date for anything not done.",
      };
    },
  });

  registry.register({
    name: "call_recall",
    description:
      "Search the user's ANALYSED PHONE CALLS (AI call analysis records " +
      "and transcribes them; each call carries a full summary, a list of " +
      "concrete FACTS, and the transcript). Use for ANY question whose " +
      "answer might live in a call — 'when will Yashmitha return', " +
      "'when is my exam', 'how much did the repair cost', 'what was my " +
      "last communication with X', 'did we fix a time yesterday'. Answer " +
      "from the facts and transcript, not only the summary. This is the " +
      "ONLY channel of past conversations: SMS and WhatsApp history " +
      "cannot be read, so never route such questions there. Only calls " +
      "made with analysis enabled exist here; if nothing matches, say so " +
      "and mention the toggle.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        person: {
          type: "string",
          description:
            "Name or number of the other party. REQUIRED whenever the " +
            "user names a person — never omit it and answer from " +
            "somebody else's call.",
        },
        daysBack: {
          type: "number",
          description:
            "How many days back to search, e.g. 4 for 'four days ago'. Omit for the last 30 days.",
        },
        query: {
          type: "string",
          description: "Topic words to find inside the calls, if the user gave any.",
        },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const days = Number(args.daysBack);
      // "4 days back" means AROUND that day, not everything since — a ±1
      // day window when a specific distance was named, else 30 days.
      let from, to;
      if (Number.isFinite(days) && days > 0) {
        const target = Date.now() - days * 86400_000;
        from = target - 86400_000;
        to = target + 86400_000;
      } else {
        from = Date.now() - 30 * 86400_000;
        to = Date.now() + 1;
      }
      // processing rows included on purpose: "what did my last call say"
      // seconds after hanging up should answer "still analysing", not
      // "no such call".
      const wheres = [`user_id = $1`, `started_at BETWEEN $2 AND $3`,
        `status IN ('done','processing')`];
      const params = [ctx.userId, from, to];
      if (args.person) {
        params.push(`%${String(args.person).trim()}%`);
        wheres.push(
          `(peer_name ILIKE $${params.length} OR peer_number ILIKE $${params.length})`);
      }
      if (args.query) {
        params.push(`%${String(args.query).trim()}%`);
        wheres.push(
          `(transcript ILIKE $${params.length} OR summary ILIKE ` +
          `$${params.length} OR facts ILIKE $${params.length})`);
      }
      const { query } = require("../db");
      const rows = await query(
        `SELECT id, peer_name, peer_number, direction, started_at,
                duration_s, summary, actions, status, facts,
                LEFT(transcript, 4000) AS transcript_excerpt
           FROM call_records WHERE ${wheres.join(" AND ")}
          ORDER BY started_at DESC LIMIT 5`,
        params
      );
      if (!rows.length) {
        return {
          ok: true,
          data: { calls: [] },
          speak:
            "I don't have an analysed call matching that. Calls are only " +
            "recorded when AI call analysis is switched on in Settings.",
        };
      }
      if (rows.every((r) => r.status === "processing")) {
        return {
          ok: true,
          data: { calls: rows },
          speak: "I'm still going through that call — give me a minute " +
            "and ask again.",
        };
      }
      return { ok: true, data: { calls: rows } };
    },
  });

  // ---------------- PEOPLE (clients/contacts the user told us about) ------

  const mem = require("../memory/service");

  registry.register({
    name: "remember_person",
    description:
      "Record or update a PERSON the user tells you about — their name, how " +
      "they relate to the user (client, patient, friend, colleague), their " +
      "organisation and location. Use for 'Ravi is my client', 'my doctor is " +
      "Dr Rao at Manipal'. A street ADDRESS (house, office, shop) is NOT the " +
      "location: save it with remember_address.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Person's name" },
        relationship: { type: "string", description: "client, patient, friend, wife, colleague…" },
        organisation: { type: "string", description: "Company or institution" },
        location: { type: "string", description: "City or place — not a street address (remember_address)" },
      },
      required: ["name"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      // The page tag (kind) follows the stated relationship, so "Riya is
      // my friend" shows Friend on her card — not a default like Patient.
      const p = await mem.upsertPerson(ctx.userId, {
        ...args,
        kind: args.relationship,
      });
      return { ok: true, data: { id: p.id, name: p.name }, speak: "Noted." };
    },
  });

  // ADDRESSES (2026-09-30). The owner: "when we ask for remember anyone
  // house address and next when we say remember that and ask for that
  // person's address it should show us." Before this an address went to
  // remember_fact, add_person_note or remember_person(location) by the
  // model's choice and came back only by luck, and only spoken.
  registry.register({
    name: "remember_address",
    description:
      "Save a PERSON's ADDRESS — house/home, office, shop — on their page " +
      "(creates the person if new). Use for 'Ravi's address is…', 'Ravi " +
      "lives at…', 'note down Ravi's house/office address', 'save this " +
      "address for Ravi', and for 'remember that' / 'save that' when the " +
      "last thing said was an address (the person it belongs to is `name`; " +
      "ask 'whose address is it?' only if no person was mentioned). The " +
      "full address, exactly as said. Saying a new one for the same " +
      "label replaces the old one. Not remember_fact, not add_person_note.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Whose address it is: 'Ravi', 'Amma', 'Dr Rao'" },
        address: { type: "string", description: "The full address as said: '12, 4th Cross, Jayanagar, Bengaluru 560011'" },
        label: { type: "string", description: "'home' (default — also for house), 'office', 'shop', or another short label" },
        relationship: { type: "string", description: "friend, client, uncle… only when the user said it" },
      },
      required: ["name", "address"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      if (!String(args.name || "").trim()) return { ok: false, needsArgs: ["name"] };
      if (!String(args.address || "").trim()) return { ok: false, needsArgs: ["address"] };
      const r = await mem.saveAddress(ctx.userId, args);
      return {
        ok: true,
        data: { name: r.person.name, label: r.label, address: r.address, created: !!r.person.created },
        deviceAction: addressCard(r.person, r.label, r.address, true),
        speak: `Saved ${r.person.name}'s ${r.label} address.`,
      };
    },
  });

  registry.register({
    name: "show_address",
    description:
      "Show and read out a saved ADDRESS of a person — it pops up on screen " +
      "as a card with Maps and Share. Use for 'what's Ravi's address', " +
      "'where does Ravi live', 'show me Ravi's address', 'send me Ravi's " +
      "office address', 'Ravi's house address?'. Not lookup_person (that " +
      "only speaks the whole file). When nothing is saved, say you don't " +
      "have it yet and offer to save it — never guess an address.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Whose address: 'Ravi'" },
        label: { type: "string", description: "'home', 'office', 'shop'… only when the user said which" },
      },
      required: ["name"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const said = String(args.name || "").trim();
      if (!said) return { ok: false, needsArgs: ["name"] };
      const r = await mem.findAddress(ctx.userId, said, args.label);
      if (!r || !r.address) {
        const who = r ? r.person.name : said;
        return {
          ok: false,
          error: `I don't have ${who}'s address yet — tell me and I'll save it.`,
          data: { name: who, known_person: !!r },
        };
      }
      return {
        ok: true,
        data: { name: r.person.name, label: r.label, address: r.address, others: r.others },
        deviceAction: addressCard(r.person, r.label, r.address, false),
        speak: addressSpeech(r),
      };
    },
  });

  registry.register({
    name: "add_person_note",
    description:
      "File a dated note on a PERSON's record — anything the user tells you " +
      "about someone that is worth keeping: money owed either way ('Chetan " +
      "owes me 15,000'), health details, preferences, family facts, things " +
      "they said. The note lands on that person's page in the app and comes " +
      "back whenever the user asks about them. Creates the person if they " +
      "are not on file yet. This is the DEFAULT place for facts about a " +
      "person — NOT create_reminder (reminders are only for 'remind me'). " +
      "NOT for an address — 'X's address is…', 'X lives at…' go to remember_address.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Person's name" },
        note: { type: "string", description: "The fact to file, in plain words, e.g. 'Owes me ₹15,000'" },
        relationship: { type: "string", description: "friend, patient, client, colleague… when the user's words imply it" },
      },
      required: ["name", "note"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const p = await mem.upsertPerson(ctx.userId, {
        name: args.name,
        relationship: args.relationship,
        // The page tag follows the stated relationship ("friend"), so a
        // friend never gets filed looking like a patient.
        kind: args.relationship,
      });
      const { run } = require("../db");
      await run(
        `INSERT INTO client_notes (user_id, client_id, text, created_at)
         VALUES ($1,$2,$3,$4)`,
        [ctx.userId, p.id, String(args.note).slice(0, 500), Date.now()]
      );
      return {
        ok: true,
        data: { person: p.name },
        speak: `Noted on ${p.name}'s page.`,
      };
    },
  });

  registry.register({
    name: "remember_case",
    description:
      "Record a CASE, matter or project — a legal case, medical record, " +
      "business project or personal matter — and optionally attach a person " +
      "to it. Use for 'his case is a property dispute in Mangalore'.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title, e.g. 'Property dispute'" },
        person: { type: "string", description: "Person this case belongs to" },
        description: { type: "string" },
        location: { type: "string" },
        status: { type: "string", description: "open, closed, on_hold" },
      },
      required: ["title"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      let personId = null;
      if (args.person) {
        const p = await mem.upsertPerson(ctx.userId, { name: args.person });
        personId = p.id;
      }
      const c = await mem.upsertCase(ctx.userId, { ...args, personId });
      return { ok: true, data: { id: c.id, title: c.title }, speak: "Got it." };
    },
  });

  registry.register({
    name: "remember_event",
    description:
      "Record a dated event tied to a person or case — a hearing, meeting, " +
      "appointment or deadline. Use for \'Ravi\'s next hearing is on September 3\'.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What the event is" },
        when: { type: "string", description: "ISO-8601 date/time if known" },
        person: { type: "string", description: "Person it relates to" },
        case_title: { type: "string", description: "Case it relates to" },
      },
      required: ["title"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      let subjectType = "", subjectId = null;
      if (args.person) {
        const p = await mem.upsertPerson(ctx.userId, { name: args.person });
        subjectType = "person"; subjectId = p.id;
      }
      const when = parseUserTime(args.when, ctx.tzOffsetMin);
      const e = await mem.addEvent(ctx.userId, {
        title: args.title,
        whenAt: when,
        subjectType, subjectId,
      });
      // Also store as a retrievable fact so plain recall finds it.
      if (subjectId) {
        await mem.remember(ctx.userId, {
          fact: args.when ? `${args.title} on ${args.when}` : args.title,
          kind: "episodic", subjectType, subjectId, importance: 4,
        });
      }
      return { ok: true, data: { id: e.id }, speak: "I'll remember that." };
    },
  });

  registry.register({
    name: "forget_memory",
    description:
      "Delete or correct something previously remembered, when the user says " +
      "it is wrong or asks you to forget it. Use for 'forget Ravi\'s hearing " +
      "date', 'Ravi is not my client anymore'.",
    risk: "high",
    inputSchema: {
      type: "object",
      properties: {
        about: { type: "string", description: "Person or case it concerns" },
        what: { type: "string", description: "What to forget, e.g. 'hearing date'" },
      },
      required: ["what"],
    },
    confirmSummary: (a) =>
      a.about ? `Forget ${a.about}'s ${a.what}` : `Forget: ${a.what}`,
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      let subjectType = "", subjectId = null;
      let match = String(args.what || "");
      if (args.about) {
        const p = await mem.findPerson(ctx.userId, args.about);
        if (p) { subjectType = "person"; subjectId = p.id; }
        // Not a saved person: their name narrows the words instead, so
        // "Ravi's hearing date" never takes Meena's.
        else match = `${args.about} ${match}`;
      }
      let r = await mem.forget(ctx.userId, { subjectType, subjectId, match });
      if (!r.count && (!r.choices.length || r.partial) && subjectId && r.specific) {
        // A saved person, but the fact was stored plainly ("Ravi's
        // hearing is on the 14th"): look again with the name as a word.
        // A full match found that way wins over the person's near ones.
        const again = await mem.forget(ctx.userId, { match: `${args.about} ${match}` });
        if (again.count || !r.choices.length || (again.choices.length && !again.partial)) r = again;
      }
      if (r.choices.length) {
        return { ok: false, error: r.partial
          ? "no memory holds all of those words — nothing was forgotten. The closest are in " +
            "choices: if one is what the user means, check with them and call again with its " +
            "words; if none is, tell them nothing like that is stored."
          : "several memories match — nothing was forgotten. " +
            "Ask the user which one they mean, then call again with its words.",
          data: { choices: r.choices } };
      }
      if (!r.count) return { ok: false, error: "nothing matching was stored" };
      return {
        ok: true,
        data: { forgotten: r.count, facts: r.forgotten,
          ...(r.others.length ? { also_stored: r.others } : {}) },
        speak: "Forgotten.",
        ...(r.others.length ? { note: "Only the closest match was forgotten. The facts in " +
          "also_stored matched too and are KEPT — mention them and ask whether those should go as well." } : {}),
      };
    },
  });

  registry.register({
    name: "lookup_person",
    description:
      "Retrieve everything stored about a person the user has told us about " +
      "(relationship, organisation, notes, linked documents, and saved " +
      "birthdays/anniversaries under `dates`, saved addresses under " +
      "`addresses`). Use for 'what do you know about Ravi', 'tell me about my " +
      "client X', 'when is Allen's birthday'. For 'what's X's address' / 'where " +
      "does X live' call show_address instead — it puts the address on screen.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Person's name" } },
      required: ["name"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const profile = await mem.recallAbout(ctx.userId, args.name);
      if (!profile) return { ok: false, error: `nothing stored about ${args.name}` };
      return { ok: true, data: profile };
    },
  });
};
