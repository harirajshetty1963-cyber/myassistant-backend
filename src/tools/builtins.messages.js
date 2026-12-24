/**
 * BUILT-IN TOOLS: horoscope, messages to other people, sending documents.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const { normalizePhone } = require("../users/phone");
const docs = require("../docs/store");
const { likeEscape, VIDEO_NOTE_MIN_BUILD, VIDEO_NOTE_MAX_WORDS, resolveRecipient } = require("./builtins.shared");

module.exports = function register() {
  registry.register({
    name: "get_horoscope",
    description: "Get the GENERIC daily horoscope for a western zodiac sign from an external astrology API. For anything personal — their kundli, rashi, nakshatra, dasha, or a reading from their own birth chart — use jyotish_chart / jyotish_reading instead.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        sign: { type: "string", description: "Zodiac sign (e.g. aries, taurus, gemini...)" },
        day: { type: "string", description: "today, tomorrow, or yesterday (default: today)" }
      },
      required: ["sign"]
    },
    async execute(args) {
      try {
        const SIGNS = new Set(["aries", "taurus", "gemini", "cancer", "leo", "virgo", "libra",
          "scorpio", "sagittarius", "capricorn", "aquarius", "pisces"]);
        const sign = String(args.sign || "").trim().toLowerCase();
        if (!SIGNS.has(sign)) return { ok: false, error: `unknown zodiac sign: ${sign.slice(0, 20)}` };
        const DAYS = { today: "TODAY", tomorrow: "TOMORROW", yesterday: "YESTERDAY" };
        const day = DAYS[String(args.day || "today").toLowerCase()] || "TODAY";
        const url = `https://horoscope-app-api.vercel.app/api/v1/get-horoscope/daily?sign=${encodeURIComponent(sign)}&day=${day}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: "follow" });
        if (!res.ok) return { ok: false, error: "the horoscope service did not answer" };
        const data = await res.json();
        return { ok: true, data: { ...(data.data || {}), note: "A general daily horoscope for the sign; say so if asked how it is made." } };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }
  });
  registry.register({
    name: "connect_to_assistant",
    description:
      "TALK TO ANOTHER PERSON'S ASSISTANT, LIVE — 'connect me to Alan's " +
      "assistant', 'let me talk to Priya's agent', 'call Ravi's assistant'. " +
      "Opens a voice call on this phone with that person's OWN assistant " +
      "(their assistant's name, voice and photo), which can take a message, " +
      "pass on something urgent, say when they are free and book an " +
      "appointment. Only for contacts who use this app. NOT for sending a " +
      "message (send_agent_message) or phoning the person (place_phone_call).",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        contact_name: { type: "string", description: "Whose assistant to connect to (e.g. Alan)" },
      },
      required: ["contact_name"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const fix = await require("../agents/contactFix").best(ctx.userId, args.contact_name).catch(() => null);
      const name = fix ? fix.name : args.contact_name;
      const who = await resolveRecipient(ctx.userId, name);
      if (who.ambiguous) {
        return { ok: false, speak: `I found more than one match — ${who.ambiguous}. Whose assistant should I connect to?` };
      }
      if (!who.appUser) {
        return {
          ok: false,
          error: who.contactPhone ? "this contact does not use MyAssistant yet" : "no saved contact by that name",
          speak: who.contactPhone
            ? `${name} does not use MyAssistant yet, so there is no assistant to connect to. I can send them a message instead.`
            : `I could not find ${name} in your contacts.`,
        };
      }
      const connect = require("../connect/service");
      try {
        const { card } = await connect.host(ctx.userId, who.appUser.id);
        return {
          ok: true,
          deviceAction: { type: "connect_assistant", hostId: card.id, ownerName: card.ownerName, assistantName: card.assistantName },
          speak: `Connecting you to ${card.ownerName}'s assistant, ${card.assistantName}.`,
        };
      } catch (e) {
        if (e instanceof connect.ConnectError) return { ok: false, error: e.message, speak: e.message };
        throw e;
      }
    },
  });
  registry.register({
    name: "send_agent_message",
    description:
      "THE DEFAULT way to send a message to a person — 'send a message to " +
      "X', 'tell X that…', 'let X know…', 'inform X…', 'tell X's agent…', " +
      "'inform X's agent that…'. NOT when the user said CALL: 'call X and " +
      "tell her…' is place_phone_call with the message. Delivers through the recipient's OWN " +
      "assistant: they get a push notification and their assistant speaks " +
      "it aloud, naming the sender. Call this IMMEDIATELY — never ask the " +
      "user to choose a channel first. DELIVERY LADDER, automatic: if the " +
      "recipient uses this app the message goes through their assistant; " +
      "if not, the phone sends it as a normal SMS text once the owner taps " +
      "Allow on the card showing the number and the words. Use send_whatsapp_message ONLY when the " +
      "user explicitly says WhatsApp. " +
      "READ IT BACK FIRST: the first call returns needs_confirmation and " +
      "sends nothing — read the message back word for word and ask in ONE " +
      "short question, e.g. 'Shall I send Ravi: I will be late?'; when they " +
      "say yes, call again with the SAME contact and message plus " +
      "confirmed:true.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        contact_name: { type: "string", description: "Who to send it to (e.g. mom, wife)" },
        message: { type: "string", description: "The message to deliver" },
        urgent: {
          type: "boolean",
          description:
            "true ONLY when the user says it is urgent or an emergency ('send an " +
            "urgent message to…', 'tell X it's urgent'). Their phone then rings " +
            "with an alert, and once more after 5 minutes if unopened.",
        },
        confirmed: {
          type: "boolean",
          description:
            "true ONLY after you read the message back to the user and they " +
            "clearly said yes to it. Never on the first call.",
        },
      },
      required: ["contact_name", "message"]
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };

      // The saved name, not the misheard one (agents/contactFix.js).
      {
        const fix = await require("../agents/contactFix").best(ctx.userId, args.contact_name).catch(() => null);
        if (fix) args = { ...args, contact_name: fix.name };
      }

      // READ IT BACK FIRST (2026-09-26; agents/readBack.js). The client:
      // "the calls or messages if my assistant conveys wrong then people
      // will not like it". Nothing goes to another person until the user
      // has heard the exact words and said yes.
      const go = require("../agents/readBack").mayGo({
        userId: ctx.userId,
        kind: "message",
        parts: [args.contact_name, args.message],
        confirmed: args.confirmed === true || args.confirmed === "true",
        userText: ctx.userText ?? null,
        unattended: Boolean(ctx.background),
      });
      if (!go) {
        return {
          ok: false,
          needs_confirmation: true,
          data: { read_back: String(args.message || ""), to: args.contact_name },
          note:
            "NOTHING HAS BEEN SENT. Read the message back to the user word " +
            "for word and ask in ONE short question whether to send it — " +
            `e.g. "Shall I send ${args.contact_name}: <the message>?". ` +
            "Never say it is sent. When they clearly say yes, call " +
            "send_agent_message again with the SAME contact and message and " +
            "confirmed:true. If they change anything, read the new words back.",
        };
      }
      
      // db exports run/one/query — `exec` does not exist, and calling it
      // threw exactly on the success path (recipient IS an app user).
      const { run, one } = require("../db");
      const push = require("../services/push");
      // 1-2. The number, and whether its owner is on the app —
      // resolveRecipient() above, shared with send_video_note so one
      // spoken name always reaches the same person (2026-09-26).
      let who = await resolveRecipient(ctx.userId, args.contact_name);
      if (who.ambiguous) {
        return {
          ok: false,
          data: `Ambiguous contact: ${who.ambiguous}`,
          speak: `I found more than one match — ${who.ambiguous}. Who should get it?`,
        };
      }
      if (!who.contactPhone) {
        // Not a dead end (2026-10-11): the closest saved names, by sound.
        const near = await require("../agents/contactFix").candidates(ctx.userId, args.contact_name).catch(() => []);
        return {
          ok: false,
          data: near.length
            ? { not_found: args.contact_name, did_you_mean: near, hint: "Ask in ONE short question which of these they meant, then call send_agent_message with that exact name and confirmed:true — do not read the message back again." }
            : "Contact not found in address book.",
          speak: near.length
            ? `I couldn't find ${args.contact_name}. Did you mean ${near.slice(0, 3).join(" or ")}?`
            : `I couldn't find ${args.contact_name} in your contacts. Could you say the name as it's saved, or give me the number?`,
        };
      }
      const { contactPhone, toPhone, appUser } = who;

      if (!appUser) {
        // CAPABILITY GATE. Automatic SMS shipped in app build 13; an older
        // install silently drops the send_sms action — and the assistant
        // would have already claimed it was sending. Never promise what
        // THIS install cannot do.
        if (!(Number(ctx.appBuild) >= 13)) {
          return {
            ok: true,
            data: "Recipient not on app; this app build cannot auto-send SMS.",
            speak:
              `${args.contact_name} isn't on the app, and this version of the ` +
              `app can't send texts by itself yet — update the app when the ` +
              `popup offers it. Meanwhile I can set up a WhatsApp message for ` +
              `you to tap send on.`,
          };
        }
        // PERMISSION, CHECKED BEFORE PROMISING. A tester was told "Alan
        // isn't on the app, so I'm sending it to them as a text message
        // instead" — and the next turn had to admit SMS permission was
        // never granted. The phone now reports what it can do, so the rung
        // that cannot run is skipped instead of announced.
        const caps = ctx.deviceCaps;
        if (caps && Array.isArray(caps.denied) && caps.denied.includes("sms") &&
            !(Array.isArray(caps.granted) && caps.granted.includes("sms"))) {
          return {
            ok: false,
            error: "sms_permission_denied",
            data: {
              recipient: args.contact_name,
              hint:
                "SMS permission is OFF on this phone, so the text CANNOT be " +
                "sent and you must not say it was. Tell them the permission " +
                "is off, offer to open Settings, and offer a WhatsApp message " +
                "they tap send on as the alternative.",
            },
          };
        }
        // EVERY SMS NEEDS THE OWNER'S TAP (SEC-H5, 2026-12-17). The
        // model's confirmed:true is not consent: a planted memory or text
        // on screen can write it too. The card is built here from the
        // RESOLVED number and the exact words, and only a real yes
        // (ctx.approved, from the confirm replay) gets past it — in every
        // turn, tainted or not. Nobody is there to tap in a scheduled run,
        // so it never texts unattended. Short codes and premium-rate
        // numbers are refused outright.
        {
          const digits = String(contactPhone || "").replace(/\D/g, "");
          const national = digits.replace(/^(91|0)(?=\d{10}$)/, "");
          if (digits.length < 10 || /^(1900|0900|900|1909|140\d{7}$)/.test(national)) {
            return {
              ok: false,
              error: "sms_number_refused",
              data: { hint: `That number (${contactPhone}) looks like a short code or premium-rate number, so no text was sent. Tell them plainly.` },
            };
          }
          if (ctx.background) {
            return {
              ok: false,
              error: "sms_needs_owner",
              data: { hint: `${args.contact_name} isn't on the app, and a text message is only sent with the owner there to approve it. Nothing was sent; tell them so they can send it.` },
            };
          }
          if (ctx.approved !== true) {
            return {
              ok: false,
              needsConfirmation: true,
              tool: "send_agent_message",
              args: { ...args, confirmed: true },
              summary: `Send a text message (SMS) to ${args.contact_name} at ${contactPhone}: "${String(args.message || "").slice(0, 500)}"`,
            };
          }
        }
        // Not on the app → the phone sends a REAL SMS (the app holds the
        // SEND_SMS permission), once the owner approved the card above;
        // the phone reports the true result to /outcomes, so "did it go?"
        // has an honest answer.
        return {
          ok: true,
          data: { channel: "sms", to: contactPhone, name: args.contact_name },
          deviceAction: {
            type: "send_sms",
            to: contactPhone,
            name: args.contact_name,
            message: args.message,
          },
          speak:
            `${args.contact_name} isn't on the app, so I'm sending it to them ` +
            `as a text message instead.`,
        };
      }

      // URGENT (owner, 2026-12-05): their phone rings with a chime and a
      // lock-screen alert, once more after 5 minutes if unopened.
      if (args.urgent === true || args.urgent === "true") {
        const u = await require("../connect/urgent").sendUrgent({
          fromId: ctx.userId, to: { id: appUser.id, phone_number: toPhone }, text: args.message,
        });
        if (!u.ok) {
          return {
            ok: false,
            error: "urgent_limit",
            data: { hint: `Urgent alerts to one person are limited to ${u.perDay} a day. Offer to send it as a normal message or to call them.` },
          };
        }
        return {
          ok: true,
          data: { delivered: true, urgent: true, rang: u.rang },
          speak: `I have sent it to ${args.contact_name} as urgent. Their phone will ring with an alert.`,
        };
      }

      // 3. User is on the app! Save to queue and push notify
      // Store the NORMALISED number: the recipient's session looks its own
      // inbox up by the same E.164 value, so anything else never arrives.
      await run(
        `INSERT INTO agent_messages (from_user_id, to_phone_number, message, created_at) VALUES ($1, $2, $3, $4)`,
        [ctx.userId, toPhone, args.message, Date.now()]
      );

      // A nudge, not the message itself. The words are spoken by their own
      // assistant when they open the app; putting them in the banner would
      // also put them on a lock screen anyone can read.
      // A muted thread still receives the message — it just does not make
      // their phone light up. Same contract as the group mute.
      const muted = await require("../routes/chat")
        .mutedBy(appUser.id, ctx.userId)
        .catch(() => false);
      // The message is saved: a push that throws must not fail the tool,
      // or the user retries and they get it twice (2026-10-11).
      let pushed = false;
      if (appUser.fcm_token && !muted) {
        pushed = await push.sendNotification(
          appUser.fcm_token,
          ctx.userName ? `${ctx.userName} Sent You a Message` : "You Have a New Message",
          "Please open the app to have your assistant read it to you.",
          // Lets the recipient's app react: fetch the inbox and have their
          // assistant SPEAK the message the moment the app is open/opened.
          { kind: "agent_message" }
        ).catch(() => false);
      } else {
        // Not an error: they simply have no device registered yet, so the
        // message waits in their inbox until they next open the app.
        console.log(`agent_message: no push token for user ${appUser.id} — will deliver on next open`);
      }

      // The recipient's own assistant may be able to acknowledge this
      // immediately (scheduling questions answered from their calendar,
      // privacy-preserving). Fire-and-forget: delivery above already
      // happened, and this must never slow the sender's turn. Runs only
      // for human-initiated sends (this tool), so an automatic reply can
      // never trigger another automatic reply.
      require("../agents/inbound")
        .onMessageDelivered({
          toUserId: appUser.id,
          fromUserId: ctx.userId,
          fromName: ctx.userName,
          text: args.message,
        })
        .catch((e) => console.warn("inbound hook:", e.message));

      // ONE RECORD, NOT TWO STORIES. This path wrote nothing to
      // task_outcomes, so the two stores the assistant consults about a
      // send disagreed: check_recent_actions saw send_agent_message ok=1
      // and said it went, check_task_outcomes saw nothing and said there
      // was no record. A tester got three contradictory answers about one
      // message in four turns — "yes, sent directly to Allen's assistant",
      // then "I can't actually send messages to Allen's assistant", then
      // "my mistake, it looks like the message went through after all".
      //
      // The SMS rung has always produced an outcome row, because the phone
      // posts one. The successful rung produced none.
      // Delivered with a notification only if the push really went (a
      // muted chat or a failed push is still in their inbox, quietly).
      const delivered = Boolean(pushed);
      require("../outcomes/store")
        .create(ctx.userId, {
          kind: "message",
          target: args.contact_name,
          status: "completed",
          path: "agent",
          // Phrased to CONTINUE "the message to X was delivered …" — see
          // outcomes/store.describe.
          detail: delivered
            ? "through their assistant, with a notification"
            : "into their inbox; their assistant will read it to them when they next open the app",
        })
        .catch((e) => console.warn("message outcome write failed:", e.message));

      return {
        ok: true,
        data: { channel: "agent", delivered, to: args.contact_name },
        speak: delivered
          ? `I have sent the message directly to ${args.contact_name}'s assistant.`
          : `It is in ${args.contact_name}'s inbox — their assistant will read ` +
            `it out when they next open the app.`,
      };
    }
  });

  registry.register({
    name: "send_document",
    description:
      "Send one of the USER'S OWN saved documents to another person who " +
      "uses this app — 'send my driving license to Allen', 'send Chetan's " +
      "receipt to Allen'. Call this DIRECTLY — never find_document or " +
      "list_person_documents first, which would pop the file on screen " +
      "mid-send; when the document belongs to a person's case file, pass " +
      "`person`. The document is copied into the recipient's documents and " +
      "their assistant tells them it arrived. Works only for registered " +
      "app users; for anyone else, tell the user to open the document and " +
      "use its Send button (WhatsApp, email…).",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        contact_name: { type: "string", description: "Who should receive it" },
        document: { type: "string", description: "Which document, e.g. 'driving license', 'receipt'" },
        person: {
          type: "string",
          description:
            "Whose case file the document is in, when the user said one — 'send CHETAN'S receipt'",
        },
        note: { type: "string", description: "Optional short message to send along" },
      },
      required: ["contact_name", "document"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { one, query } = require("../db");
      const fs = require("fs");

      // 1. Which document? A person scope ("CHETAN'S receipt") resolves
      // through their case file; otherwise full-library text search. Only
      // a confident match may be sent — the recency fallback is fine for
      // showing, but silently mailing a guessed document to another
      // person is not.
      let docId = null;
      if (args.person) {
        const intel = require("../docs/intelligence");
        const r = await intel.findDocuments(ctx.userId, args.document, {
          person: args.person,
        });
        if (r.found && r.documents.length === 1) {
          docId = r.documents[0].id;
        } else if (r.found && r.documents.length > 1) {
          const titles = r.documents.map((x) => x.title).slice(0, 4).join("; ");
          return {
            ok: false,
            error: `${args.person} has several matches — ${titles}. Ask which one to send.`,
          };
        } else {
          return {
            ok: false,
            error: `no document matching "${args.document}" in ${args.person}'s file`,
          };
        }
      } else {
        const found = await docs.searchDocuments(ctx.userId, args.document);
        const hit = found && found.exact && found.hits && found.hits[0];
        if (!hit) {
          const recent = ((found && found.hits) || [])
            .map((x) => x.title || x.filename)
            .filter(Boolean)
            .slice(0, 3)
            .join("; ");
          return {
            ok: false,
            error:
              `no saved document clearly matching "${args.document}"` +
              (recent ? ` — recent saves: ${recent}. Ask which one to send.` : ""),
          };
        }
        docId = hit.id;
      }
      const d = await one(
        `SELECT * FROM documents WHERE user_id=$1 AND id=$2`,
        [ctx.userId, docId]
      );
      if (!d || !d.path || !fs.existsSync(d.path)) {
        return { ok: false, error: "that document's file is missing on the server" };
      }
      const docName = d.title || d.filename || "document";

      // 2. The recipient must be a REGISTERED user — same resolution rules
      // as send_agent_message, condensed: address book first, then a
      // single unambiguous registered-user name match.
      const contactLower = String(args.contact_name).trim().toLowerCase();
      const { resolveContact } = require("../users/resolve");
      const { match, candidates } = await resolveContact(ctx.userId, args.contact_name);
      let phone = normalizePhone(match?.phone || "");
      if (!phone && candidates?.length) {
        const phones = candidates.map((c) => normalizePhone(c.phone)).filter(Boolean);
        const regd = await query(
          `SELECT phone_number FROM users
            WHERE phone_number = ANY($1) AND phone_verified_at IS NOT NULL`,
          [phones]
        ).catch(() => []);
        if (regd.length === 1) phone = regd[0].phone_number;
      }
      let appUser = phone
        ? await one(
            `SELECT id, name, fcm_token FROM users
              WHERE phone_number=$1 AND phone_verified_at IS NOT NULL LIMIT 1`,
            [phone]
          )
        : null;
      if (!appUser) {
        const users = await query(
          `SELECT id, name, fcm_token, phone_number FROM users
            WHERE phone_verified_at IS NOT NULL AND phone_number IS NOT NULL
              AND (lower(name) = $1 OR lower(name) LIKE $2 || ' %' ESCAPE '\\')`,
          [contactLower, likeEscape(contactLower)]
        ).catch(() => []);
        if (users.length === 1) {
          appUser = users[0];
          phone = users[0].phone_number;
        }
      }
      if (!appUser) {
        return {
          ok: false,
          error: `${args.contact_name} is not a registered app user`,
          speak:
            `${args.contact_name} isn't on the app, so I can't deliver it ` +
            `directly — open the document and use its Send button to share ` +
            `it on WhatsApp instead.`,
        };
      }

      // 3. COPY into the recipient's library — their own row and file, so
      // the sender later deleting theirs never breaks the received copy.
      // Metadata rides along; the copy is instantly searchable, no re-OCR.
      const buffer = fs.readFileSync(d.path);
      const copy = await docs.createDocument(appUser.id, {
        buffer,
        filename: d.filename,
        mime: d.mime,
        note: `sent by ${ctx.userName || "a contact"}`,
        // A document that came by email stays marked as outside content in
        // the recipient's library too: forwarding must not launder it.
        ...(d.source === "email"
          ? { source: { kind: "email", ref: "", label: d.source_label, verified: !!d.source_verified } }
          : {}),
      });
      await docs.setMetadata(appUser.id, copy.id, {
        title: d.title,
        category: d.category,
        docDate: d.doc_date,
        summary: d.summary,
        tags: d.tags,
        fullText: d.full_text,
      });

      // 4. Announce through the normal agent-message channel: push nudge
      // now, spoken delivery when they next talk to their assistant, and
      // "show the document X sent" works because the copy is THEIRS.
      const text =
        (args.note ? `${String(args.note).slice(0, 300)} — ` : "") +
        `I've sent you a document: "${docName}". Ask your assistant to show it.`;
      await query(
        `INSERT INTO agent_messages
           (from_user_id, to_phone_number, message, document_id, from_document_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [ctx.userId, phone, text, copy.id, d.id, Date.now()]
      );
      // A nudge, not the content — same contract as send_agent_message:
      // the recipient's own assistant speaks it when they open the app.
      const docMuted = await require("../routes/chat")
        .mutedBy(appUser.id, ctx.userId)
        .catch(() => false);
      if (appUser.fcm_token && !docMuted) {
        try {
          await require("../services/push").sendNotification(
            appUser.fcm_token,
            ctx.userName
              ? `${ctx.userName} Sent You a Document`
              : "Document Received",
            "Please open the app to have your assistant show it to you.",
            { kind: "agent_message" }
          );
        } catch (e) {
          console.error("send_document push:", e.message);
        }
      }

      return {
        ok: true,
        data: { sent: docName, to: appUser.name },
        speak: `Sent — ${appUser.name} now has your ${docName} and will be told it arrived.`,
      };
    },
  });

  // ---------------- SEND MESSAGES AS YOU: VIDEO NOTES ----------------
  //
  // The owner, 2026-09-26: "send a video note for Danush saying he should
  // meet me at twelve PM". The assistant writes the script; the clip is
  // made later — by hand, in Colab, from the 30-second video the user
  // recorded in You → Send messages as you — and the admin panel's upload
  // delivers it (videonotes/service.js). So this tool QUEUES a note and
  // says so; it never claims anything went.
  registry.register({
    name: "send_video_note",
    description:
      "Send a VIDEO NOTE / video message in the user's OWN face and voice " +
      "to a person — 'send a video note to Danush saying meet me at 12', " +
      "'video message amma that I'll be late'. YOU write `script`: what the " +
      "user would say to them, in the user's first person, one breath (60 " +
      "words at most), in the language the user spoke. The clip is made " +
      "later from the 30-second video the user recorded in the app and is " +
      "labelled as AI-made for the recipient, so it is NOT sent now — never " +
      "say it was sent. READ IT BACK FIRST: the first call returns " +
      "needs_confirmation — read the script back word for word and ask in " +
      "ONE short question; when they say yes, call again with the SAME `to` " +
      "and `script` plus confirmed:true. Not for making a video of a scene " +
      "(generate_video) or a plain text message (send_agent_message).",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Who gets it — the name the user said (e.g. Danush, amma)" },
        script: {
          type: "string",
          description:
            "What the user says in the clip, written by you: their first person, " +
            "one breath (60 words at most), in the language they spoke",
        },
        language: { type: "string", description: "The script's language, e.g. English, Malayalam, Hindi" },
        confirmed: {
          type: "boolean",
          description:
            "true ONLY after you read the script back to the user and they " +
            "clearly said yes to it. Never on the first call.",
        },
      },
      required: ["to", "script"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      // The registry already refuses this in scheduled runs; this is the
      // belt: words in the user's own face need the user there to hear
      // them read back, and readBack waves unattended runs through.
      if (ctx.background) {
        return {
          ok: false,
          error: "a video note needs the user there to approve the words — it cannot be sent from a scheduled task",
        };
      }
      const to = String(args.to || "").trim();
      const script = String(args.script || "").replace(/\s+/g, " ").trim();
      if (!to) return { ok: false, error: "who should get it? ask the user" };
      if (!script) {
        return { ok: false, error: "write the script first: what the user would say, in their first person" };
      }
      const words = script.split(" ").length;
      if (words > VIDEO_NOTE_MAX_WORDS) {
        return {
          ok: false,
          error:
            `the script is ${words} words — shorten it to one breath ` +
            `(${VIDEO_NOTE_MAX_WORDS} words at most) and call again`,
        };
      }

      // 1. Their identity video, with consent on record. Each "not yet"
      // is one line and, from build 118 (the recorder screen), the screen
      // itself — an older app would hear "opening" and find nothing.
      const vn = require("../videonotes/store");
      const profile = await vn.getProfile(ctx.userId);
      const canOpen = Number(ctx.appBuild) >= VIDEO_NOTE_MIN_BUILD;
      const openIt = canOpen ? { deviceAction: { type: "open_app_screen", screen: "avatar_identity" } } : {};
      if (!profile || !profile.video_key) {
        return {
          ok: false,
          error: "no_identity_video",
          speak: canOpen
            ? "First record your 30-second video in You, Send messages as you — then I can make video notes in your face and voice."
            : "Video notes need the latest app update. Once it's in, record your 30-second video in You, Send messages as you.",
          ...openIt,
        };
      }
      if (Number(profile.consented) !== 1) {
        // They withdrew it; the video is still there, so re-recording
        // would be the wrong thing to ask for.
        return {
          ok: false,
          error: "consent_required",
          speak: "Video notes need your OK first — agree again in You, Send messages as you.",
          ...openIt,
        };
      }
      if (Number(profile.enabled) !== 1) {
        return {
          ok: false,
          error: "video_notes_off",
          speak: "Video notes are switched off. Turn on Send as you in You, Send messages as you, then ask me again.",
          ...openIt,
        };
      }

      // 2. Who — exactly the person a text message would reach.
      const who = await resolveRecipient(ctx.userId, to);
      if (who.ambiguous) {
        return {
          ok: false,
          data: `Ambiguous contact: ${who.ambiguous}`,
          speak: `I found more than one match — ${who.ambiguous}. Who should get it?`,
        };
      }
      if (!who.contactPhone || !who.toPhone) {
        return {
          ok: false,
          data: "Contact not found in address book.",
          speak: `I couldn't find a phone number for ${to} in your synced contacts.`,
        };
      }

      // 3. READ IT BACK (agents/readBack.js) — its own slot, so a text
      // message waiting for its yes is never approved by this one's.
      const go = require("../agents/readBack").mayGo({
        userId: ctx.userId,
        kind: "video_note",
        parts: [to, script],
        confirmed: args.confirmed === true || args.confirmed === "true",
        userText: ctx.userText ?? null,
        unattended: false,
      });
      if (!go) {
        return {
          ok: false,
          needs_confirmation: true,
          data: { read_back: script, to },
          note:
            "NOTHING HAS BEEN MADE OR SENT. Read the script back to the user " +
            "word for word and ask in ONE short question — e.g. \"Shall I " +
            `make a video note for ${to} saying: <the script>?". When they ` +
            "clearly say yes, call send_video_note again with the SAME to and " +
            "script and confirmed:true. If they change anything, read the new " +
            "words back.",
        };
      }

      // 4. Queue it for the owner. The waiting is a row, not a job — made
      // from the profile as it is at THIS moment, under lock: a withdrawal
      // or "Delete everything" since step 1 means no note.
      const render = await vn.createRenderFromProfile({
        userId: ctx.userId,
        recipientName: who.name || to,
        recipientPhone: who.toPhone,
        recipientUserId: who.appUser ? who.appUser.id : null,
        script,
        language: args.language,
      });
      if (!render) {
        return {
          ok: false,
          error: "consent_required",
          speak: "Video notes aren't on for you any more, so I didn't make it. Check You, Send messages as you.",
          ...openIt,
        };
      }
      // One record for "did my video note go?" — moved on by the admin
      // upload (completed), a failure, or a cancel.
      require("../outcomes/store")
        .create(ctx.userId, {
          kind: "message",
          target: to,
          status: "requested",
          path: "video_note",
          externalId: `video_note:${render.id}`,
          detail: "a video note in your face and voice, being made",
        })
        .catch((e) => console.warn("video note outcome write failed:", e.message));
      require("../audit/log")
        .record(ctx.userId, "video_note.requested", `video note #${render.id} for ${who.name || to}`)
        .catch(() => {});

      const onApp = Boolean(who.appUser);
      return {
        ok: true,
        data: { status: "pending", video_note_id: Number(render.id), to, on_app: onApp },
        speak: onApp
          ? `Your video note for ${to} is being made — it will reach them as soon as it's ready.`
          : `Your video note for ${to} is being made. ${to} isn't on the app, so when it's ready ` +
            `I'll put it in your documents for you to share.`,
        note:
          "The note is QUEUED, not sent. Say it is being made and will reach " +
          "them when it's ready. Never say it was sent or delivered.",
      };
    },
  });
};
