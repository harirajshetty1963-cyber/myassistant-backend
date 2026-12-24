/**
 * BUILT-IN TOOLS: phone calls the assistant places.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");

module.exports = function register() {
  // DOCUMENT EXPIRY. Renewal reminders are filed automatically when a
  // policy, licence or passport is scanned (docs/expiry.js); this answers
  // "when does my insurance expire?" and "is anything expiring soon?".
  registry.register({
    name: "list_expiring_documents",
    description:
      "Which of the user's saved documents expire or need renewing, " +
      "soonest first — 'when does my car insurance expire', 'is anything " +
      "expiring soon', 'my licence validity'. Dates are read from scanned " +
      "policies, licences, passports, PUC and warranty cards; renewal " +
      "reminders are already set 30 and 7 days before and on the day.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        within_days: { type: "integer", description: "Only those expiring within this many days. Optional." },
      },
    },
    async execute(args, ctx) {
      const uid = Number(ctx?.userId || 0);
      if (!uid) return { ok: false, error: "not signed in" };
      const within = Number.isFinite(Number(args.within_days)) && args.within_days !== undefined
        ? Number(args.within_days) : null;
      const documents = await require("../docs/expiry").listExpiring(uid, { withinDays: within });
      return {
        ok: true,
        data: {
          documents,
          note: documents.length ? undefined
            : "No saved document has an expiry date. Scanning a policy, licence or passport adds it, with renewal reminders.",
        },
      };
    },
  });

  // ---------------- DEVICE ACTIONS ----------------
  // These CANNOT be performed by the server. Android/iOS require the app to
  // initiate them, so the tool returns an authorized action for the app and
  // the app reports the real outcome. The agent must never claim success.

  registry.register({
    name: "place_phone_call",
    requiresPermission: "phone",
    description:
      "Call one of the user's contacts. Use for 'call mom', 'ring Ravi'. " +
      "EMERGENCIES work too: 'call an ambulance / the police / fire " +
      "brigade / emergency / 112' — pass that service word or code as the " +
      "name and the phone dials India's emergency short code directly. " +
      "Act IMMEDIATELY on emergency requests, never ask follow-ups. " +
      "When the user wants a message DELIVERED for them ('call Chethan and " +
      "tell him I'll be late'), pass it as `message` — if the agent-calling " +
      "service is configured, the assistant places the call itself and " +
      "speaks the message so the user doesn't have to talk; otherwise the " +
      "phone dials the contact directly for the user to speak. " +
      "WAKE-UP / SELF CALLS: 'call me and remind me…', 'give me a wake-up " +
      "call' — pass the literal name 'me' plus the reminder as `message`; " +
      "the assistant rings the user's own registered number ONCE; it calls " +
      "again only when the user asked for repeats ('keep calling till I'm " +
      "up', 'try three times') — then pass retry_times, and " +
      "retry_gap_minutes when they gave a gap. " +
      "WHATSAPP vs NORMAL: pass via='whatsapp' ONLY when the " +
      "user actually said WhatsApp ('WhatsApp call amma', 'call him on " +
      "WhatsApp'), and via='whatsapp_video' for a WhatsApp video call. " +
      "Any other call — including a plain 'call amma' — is via='phone'. " +
      "Never swap one for the other: they ring differently and a WhatsApp " +
      "call uses the other person's data. " +
      "READ IT BACK FIRST: a call that delivers a `message` to someone " +
      "else goes out only after you have read that message back to the " +
      "user word for word and they said yes. The first call returns " +
      "needs_confirmation — ask in ONE short question, e.g. 'Shall I call " +
      "Ravi and say: I will be late by ten minutes?', and when they agree " +
      "call again with the SAME name and message plus confirmed:true. If " +
      "they change anything, read the new words back instead. " +
      "ASK ONCE, NEVER TWICE: if the user said now / directly / don't ask in " +
      "the request, call straight away with confirmed:true. Once they said " +
      "yes for a person, a retry or a re-dial to the same person NEVER asks " +
      "again. Spelling: use the contact name as SAVED (the tool corrects " +
      "names misheard by speech recognition and tells you the saved one). " +
      "LANGUAGE: when they want the message said in a language " +
      "('leave a message in Malayalam'), write `message` IN that language " +
      "and its own script, and set `language`. " +
      "DUPLICATE CONTACTS: if the phone reports that the name matches " +
      "several saved contacts (e.g. 'Ravi 1', 'Ravi 2', 'Ravi 3'), NO " +
      "call was placed — ask which one in one short question, saying the " +
      "names exactly as saved, then call this tool again with the full " +
      "saved name the user picked. " +
      "IMPORTANT: this tool only ASKS the phone to try — the contact is " +
      "not even looked up yet, so NEVER say 'calling X now'; say you are " +
      "finding them. The contact may not exist or permissions may be off. " +
      "NEVER say the call was made or " +
      "delivered until a [SYSTEM] message confirms it; if a [SYSTEM] " +
      "message reports an ERROR, tell the user plainly that the call " +
      "FAILED and why.",
    // MEDIUM, deliberately (Dhanush, twice): "call Allen Lobo" must just
    // dial — the user watches their own phone place the call and can end
    // it in one tap, so a spoken should-I-call round-trip on every
    // explicit command was pure friction. Money and anything irreversible
    // stay high-risk.
    risk: "medium",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Contact name to call" },
        message: {
          type: "string",
          description:
            "The message to deliver or question to ask on the call, when the user asked you to pass one on",
        },
        language: {
          type: "string",
          description:
            "The language the message is to be SPOKEN in on the call, when " +
            "the user named one or gave the message in one — 'Malayalam', " +
            "'Kannada', 'Hindi', 'Tamil', 'Telugu'. Write `message` itself " +
            "in that language and its own script.",
        },
        confirmed: {
          type: "boolean",
          description:
            "true ONLY after you read the message back to the user and they " +
            "clearly said yes to it. Never on the first call.",
        },
        tone: {
          type: "string",
          description:
            "HOW THE CALL SHOULD SOUND, in a few words. Pass it when the " +
            "user asked for a manner ('be firm', 'tell him it's urgent') " +
            "OR when the situation plainly has one: money owed, an " +
            "overdue EMI or rent → 'firm'; a birthday, wedding or " +
            "congratulations → 'warm and happy'; illness or a death → " +
            "'gentle'; something promised and still not done → 'serious " +
            "and disappointed'; an emergency → 'urgent'. Leave it out for " +
            "a plain message or question: the default is warm and " +
            "respectful. Never pass abuse, insults or threats — the call " +
            "refuses them and goes out firm instead.",
        },
        voice: {
          type: "string",
          enum: ["woman", "man"],
          description:
            "WHOSE VOICE makes the call when the assistant places it: 'woman' " +
            "(default) or 'man'. Pass it ONLY when the user asked ('use a " +
            "male voice', 'let a lady call her') — never choose it yourself.",
        },
        retry_times: {
          type: "integer",
          description:
            "HOW MANY TIMES TO CALL AGAIN if nobody answers. Send this " +
            "ONLY when the user has told you — never assume a number. " +
            "0 or omitted means one attempt and no retry.",
        },
        retry_gap_minutes: {
          type: "integer",
          description:
            "Minutes between those attempts, when the user gave one.",
        },
        via: {
          type: "string",
          description:
            "WHICH APP PLACES IT. 'phone' (default) for a normal call. " +
            "Otherwise the app the user NAMED, lowercased, exactly as they " +
            "said it: 'whatsapp', 'telegram', 'signal', 'viber', 'skype', " +
            "'botim' — any calling app on their phone works, because the " +
            "app is looked up on the contact rather than from a fixed " +
            "list. Add '_video' for a video call: 'whatsapp_video', " +
            "'telegram_video'. Use an app ONLY when they said one; a bare " +
            "'call Ravi' is always 'phone'. Never substitute one for " +
            "another — they ring differently and an app call uses the " +
            "other person's data.",
        },
      },
      required: ["name"],
    },
    confirmSummary: (a) => {
      const v = String(a.via || "phone").toLowerCase();
      const app = v === "phone" || !v ? "" : v.replace(/_video$/, "");
      // Apps people will read back: spelled the way they spell themselves.
      // Anything else is simply capitalised — the list is a courtesy, not
      // a gate, so a new app still reads sensibly.
      const BRAND = {
        whatsapp: "WhatsApp", telegram: "Telegram", signal: "Signal",
        viber: "Viber", skype: "Skype", botim: "BOTIM", imo: "imo",
        messenger: "Messenger", duo: "Duo", meet: "Google Meet",
        instagram: "Instagram", snapchat: "Snapchat", zoom: "Zoom",
      };
      const pretty = app
        ? BRAND[app] || app.charAt(0).toUpperCase() + app.slice(1)
        : "";
      const how = !app
        ? "Call"
        : `${pretty}${v.endsWith("_video") ? " video" : ""} call`;
      return a.message ? `${how} ${a.name} and say: ${a.message}` : `${how} ${a.name}`;
    },
    async execute(args, ctx) {
      // The app decides HOW to act on this from agent_available: with a
      // message and the relay configured it asks the server to place the
      // call (Hari speaks it herself); otherwise it dials directly.
      // ANY named app, not a fixed list — the phone looks it up on the
      // contact. Only a bare/absent value means a normal call.
      const rawVia = String(args.via || "phone").trim().toLowerCase()
        .replace(/[^a-z0-9_]/g, "");
      const via = !rawVia || rawVia === "phone" || rawVia === "normal" ? "phone" : rawVia;
      // An in-app call is placed by that app on the handset, so the relay
      // — which dials real telephony from our own number — never applies
      // to one, whichever app it is.
      const agentCall = require("../agents/agentCall");
      const agentConfigured = via === "phone" && agentCall.enabled();

      // "Call ME" — wake-up call to the user's own verified number, placed
      // right here (no contact lookup, no device). Redials only when the
      // user asked for repeats (retry_times).
      if (/^(me|myself|my\s*(own\s*)?(phone|number|mobile))$/i.test(String(args.name || "").trim())) {
        if (!agentConfigured) {
          return {
            ok: false,
            error:
              "calling isn't configured on this server yet, so I can't ring " +
              "the user's phone — offer to set a loud reminder alarm instead",
          };
        }
        if (!ctx?.userId) return { ok: false, error: "not signed in" };
        const me = await require("../db").findById(ctx.userId);
        const own = String(me?.phone_number || "").trim();
        if (!own) {
          return {
            ok: false,
            error:
              "the user's own phone number isn't verified in their profile, " +
              "so there is nothing to dial — ask them to add it in Profile, " +
              "and offer a reminder alarm as the alternative",
          };
        }
        const task = String(args.message || "").trim() ||
          "Check in with them as they requested.";
        try {
          const { id } = await require("../agents/agentCall").start({
            userId: ctx.userId,
            userName: me?.name ? String(me.name).split(" ")[0] : null,
            toNumber: own,
            contactName: me?.name ? String(me.name).split(" ")[0] : "you",
            task,
            // The language asked for ("call me and tell me in Malayalam"),
            // else the message's script (agents/callLanguage.js).
            lang: (require("../agents/callLanguage").resolve({
              requested: args.language, message: task, userText: ctx.userText,
            }) || {}).code || ctx.lang || null,
            selfCall: true,
            retryTimes: args.retry_times,
            retryGapMinutes: args.retry_gap_minutes,
            tone: args.tone,
            gender: args.voice,
          });
          // PROMISE ONLY THE RETRY THAT IS ON THE CALL. This always said
          // "I'll try again in five minutes", while an unanswered call with
          // no retry_times ends after one ring (agentCall.start: absent an
          // instruction, ONE attempt) — and when there is a retry, its gap
          // is the call's own, not a fixed five.
          const rec = require("../agents/agentCall").get(id);
          const again = rec ? Number(rec.maxAttempts) - 1 : 0;
          const mins = rec ? Math.max(1, Math.round(Number(rec.retryMs) / 60000)) : 0;
          return {
            ok: true,
            data: { call_id: id, to: "own number" },
            speak: again > 0
              ? `I'll ring your phone now — if you don't pick up, I'll try ` +
                `again in ${mins} minute${mins === 1 ? "" : "s"}` +
                `${again > 1 ? `, up to ${again} more times` : ""}.`
              : "I'll ring your phone now.",
          };
        } catch (e) {
          if (e?.code === "quota") {
            return { ok: false, error: "today's limit for placed calls is reached" };
          }
          if (e?.code === "credits") {
            return { ok: false, error: `the call was not placed: ${e.message}` };
          }
          if (e?.code === "bad_number") {
            return {
              ok: false,
              error:
                "the user's own number in their profile is not a valid phone " +
                "number, so nothing was dialled — ask them to correct it in " +
                "Profile, and offer a reminder alarm instead",
            };
          }
          // The calling service's own reply named the provider and carried
          // a phone number, and this text is what the model reads out. The
          // plain fact and the fallback are all the owner needs; the detail
          // is in the server log and the admin panel.
          return {
            ok: false,
            error:
              "the calling service failed, so the user's phone was NOT rung — " +
              "tell them plainly that the call could not be placed, and offer " +
              "a loud reminder alarm instead",
          };
        }
      }

      // THE NAME AS SAVED (2026-10-11, agents/contactFix.js): "Ashratha
      // Rao" as heard is "Ashalatha Rao" in their contacts. Emergency
      // services are never "corrected" into a contact.
      let heardAs = null;
      // A numbered answer to "which one?" ("2", "the second one", "ending
      // 8765") is the phone's to resolve against the list it just read
      // out (contact_pick.dart): never "corrected" into a contact name.
      const numberedPick = /^\s*(?:#|no\.?|number|option|the)?\s*(?:\d{1,2}|first|second|third|fourth|fifth|sixth|last|one|two|three|four|five|six)(?:st|nd|rd|th)?(?:\s+one)?\s*$|ending\s*\d{3,}|^\s*\d{4}\s*$/i
        .test(String(args.name || ""));
      if (!numberedPick && !/\b(ambulance|police|fire|emergency|helpline|10[0-9]|112)\b/i.test(String(args.name || ""))) {
        const fix = await require("../agents/contactFix").best(ctx?.userId, args.name).catch(() => null);
        if (fix) {
          heardAs = String(args.name);
          args = { ...args, name: fix.name };
        }
      }

      // READ IT BACK FIRST (2026-09-26; agents/readBack.js). Only a call
      // that DELIVERS WORDS for the user: a plain "call Ravi" still just
      // dials (his rule), and on a direct dial the user speaks for
      // themself. The language goes with it (agents/callLanguage.js).
      const language = require("../agents/callLanguage").resolve({
        requested: args.language, message: args.message, userText: ctx?.userText,
      });
      if (args.message && agentConfigured && !agentCall.relayDown()) {
        const go = require("../agents/readBack").mayGo({
          userId: ctx?.userId,
          kind: "call",
          parts: [args.name, args.message],
          confirmed: args.confirmed === true || args.confirmed === "true",
          userText: ctx?.userText ?? null,
          unattended: Boolean(ctx?.background),
        });
        if (!go) {
          const said = language && language.code !== "en" ? ` (in ${language.name})` : "";
          return {
            ok: false,
            needs_confirmation: true,
            data: {
              read_back: String(args.message),
              to: args.name,
              ...(heardAs ? { heard_as: heardAs, note_name: `"${heardAs}" is saved as "${args.name}" — say the saved name.` } : {}),
              language: language ? language.name : null,
            },
            note:
              "NOTHING HAS BEEN DIALLED. Read the message back to the user " +
              `word for word${said} and ask in ONE short question whether ` +
              `to call ${args.name} and say it — e.g. "Shall I call ${args.name} ` +
              "and say: <the message>?\". Phrase it as a question, never as " +
              "'I am calling'. When they clearly say yes, call place_phone_call " +
              "again with the SAME name and message and confirmed:true. If they " +
              "change anything, use their new words and read those back instead.",
          };
        }
        require("../agents/callLanguage").remember(ctx?.userId, args.message, language);
      }

      // THE CALLING SERVICE REJECTED US A MOMENT AGO. A relayed message
      // would fail the same way, and the phone would then dial the contact
      // itself with nothing said about why (2026-09-24, all day). So skip
      // the relay while that lasts: the phone dials directly — the same
      // path as "not configured" — and the assistant SAYS the service
      // failed instead of promising a call it cannot make.
      const serviceDown =
        agentConfigured && Boolean(args.message) && agentCall.relayDown();
      const agentAvailable = agentConfigured && !serviceDown;
      const relaying = Boolean(args.message) && agentAvailable;
      return {
        ok: true,
        note:
          (serviceDown
            ? "The assistant's calling service failed on the last attempt, " +
              "so it will NOT speak on this call: the phone dials the " +
              "contact directly and the user gives the message themself. " +
              "Tell the user that plainly. "
            : "") +
          "Nothing has dialled yet — the phone is now trying to resolve " +
          "the contact. Wait for the [SYSTEM] status message before " +
          "reporting the outcome; never claim the call was placed on " +
          "your own.",
        ...(serviceDown
          ? { data: { call_service: "failed", fallback: "direct_dial" } }
          : heardAs ? { data: { calling: args.name, heard_as: heardAs } } : {}),
        deviceAction: {
          type: "resolve_and_call",
          name: args.name,
          message: args.message || null,
          // Build 112 posts it back with the task; older apps are covered
          // by callLanguage.remember above.
          language: language ? language.code : null,
          agent_available: agentAvailable,
          via,
          retry_times: Number(args.retry_times) || 0,
          retry_gap_minutes: Number(args.retry_gap_minutes) || 0,
          tone: args.tone || null,
          voice: args.voice === "man" ? "man" : args.voice === "woman" ? "woman" : null,
        },
        // NOT "calling X now": the contact has not even been looked up
        // yet. Testers were told "Calling Dikshit Pujari now" and then, a
        // beat later, that no such contact exists — the phone reports the
        // truth on /call_result and the model speaks THAT.
        speak: via !== "phone"
          ? `Looking up ${args.name} for a WhatsApp call…`
          : relaying
          ? `Let me find ${args.name} and call them — I'll tell you how it goes.`
          : serviceDown
          ? `My calling service couldn't place calls just now, so I'll dial ${args.name} from your phone — you can tell them yourself.`
          : args.message
            ? `I can't speak on calls myself on this setup, so I'll connect you to ${args.name} directly.`
            : `Looking up ${args.name}…`,
      };
    },
  });
};
