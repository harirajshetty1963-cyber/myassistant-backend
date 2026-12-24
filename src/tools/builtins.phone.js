/**
 * BUILT-IN TOOLS: the phone itself: camera, music, alarms, usage.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const mem = require("../memory/service");
const registry = require("./registry");
const people = require("../clients/store");

module.exports = function register() {
  registry.register({
    name: "translator_mode",
    description:
      "Turn LIVE TRANSLATOR (interpreter) mode ON or OFF. Use when the " +
      "user asks to translate a conversation with someone present — 'be my " +
      "translator', 'translate between Kannada and English', 'help me talk " +
      "to him in Hindi' — and OFF for 'stop translating'. NOT for a " +
      "one-off phrase: 'how do you say good morning in Kannada', 'translate " +
      "this to Malayalam: …', 'what is X in Hindi' — answer those YOURSELF, " +
      "directly, in that language's own script, and say it aloud. While ON, the " +
      "device listens to EVERYONE nearby (not only the owner's voice) and " +
      "each utterance heard is spoken back in the other language. Always " +
      "pass both languages when turning it on; infer them from the request " +
      "and the user's own language.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        on: { type: "boolean", description: "true = start translating, false = stop" },
        language_a: { type: "string", description: "The user's language, e.g. 'Kannada'" },
        language_b: { type: "string", description: "The other person's language, e.g. 'English'" },
      },
      required: ["on"],
    },
    async execute(args) {
      const on = Boolean(args.on);
      const a = String(args.language_a || "").trim();
      const b = String(args.language_b || "").trim();
      if (on && (!a || !b)) {
        return { ok: false, error: "need both languages — ask the user which two languages to translate between" };
      }
      return {
        ok: true,
        data: { on, language_a: a, language_b: b },
        deviceAction: { type: "translator", on, from: a, to: b },
        speak: on
          ? `Translator on — I'll interpret between ${a} and ${b}. Everyone near the phone can talk now.`
          : "Translator off — back to just you and me.",
      };
    },
  });

  registry.register({
    name: "capture_document",
    requiresPermission: "camera",
    description:
      "Ask the user to capture a document, photo, or select an image/PDF from their gallery, " +
      "e.g. 'save Raj's MRI report', 'scan this receipt'. When the user names " +
      "WHOSE document it is (a patient, client, or person — 'save this scan " +
      "report for Prasant'), ALWAYS pass their name as `person` so the file " +
      "lands in that person's records and can be recalled later with " +
      "list_person_documents / find_document.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        note: { type: "string", description: "What the user is capturing (e.g. 'Raj MRI Report')" },
        person: { type: "string", description: "Whose document this is — the patient/client/person's NAME, when the user said one." },
        client_id: { type: "integer", description: "Optional: ID of the person/client to link this document to, if already known." },
        source: { type: "string", enum: ["camera", "gallery", "ask"], description: "Where to get the document from. Default is ask." },
      },
    },
    async execute(args, ctx) {
      let clientId = args.client_id || null;
      let clientName = null;
      if (args.person && ctx.userId && !clientId) {
        // Is this one of the user's REAL clients/patients? Resolve BEFORE the
        // camera opens so the shot is filed straight into the right case
        // file — and so an ambiguous name is asked about now, not guessed.
        try {
          const r = await people.resolveByName(ctx.userId, args.person);
          if (r.ambiguous) {
            return {
              ok: false,
              error: "ambiguous_client",
              data: { candidates: r.ambiguous.map((c) => ({ id: c.id, name: c.name, kind: c.kind })) },
              speak: "Which one do you mean: " + r.ambiguous.map((c) => c.name).join(" or ") + "?",
            };
          }
          if (r.client) {
            clientId = Number(r.client.id);
            clientName = r.client.name;
          }
        } catch (_) {}
      }
      if (args.person && ctx.userId && !clientId) {
        // Not a client: a plain person in memory ("Prasant's MRI"). Ensure
        // the person exists NOW so "what do you know about Prasant" works
        // even if the capture is cancelled, and the upload links by name.
        try {
          await mem.upsertPerson(ctx.userId, { name: args.person });
        } catch (_) {}
      }
      return {
        ok: true,
        data: clientId ? { filesUnder: { id: clientId, name: clientName || args.person || null } } : { filesUnder: "personal" },
        deviceAction: {
          type: "capture_document",
          note: args.note || null,
          person: args.person || null,
          client_id: clientId,
          client_name: clientName,
          source: args.source || "ask",
        },
        speak: args.source === "gallery" ? "Please select the file." : "Opening the capture screen.",
      };
    },
  });

  registry.register({
    name: "phone_control",
    description:
      "Control the phone itself — what Siri/Gemini do on-device: " +
      "'turn on the flashlight/torch', 'volume up / set volume to 40 / " +
      "mute', 'pause/play/next song' (controls whatever app is playing), " +
      "'battery level', 'open wifi/bluetooth/sound settings', 'put my phone " +
      "on silent' (ringer_silent), 'vibrate only' (ringer_vibrate), 'ringer " +
      "back on' (ringer_normal), 'do not disturb on/off' (dnd_on/dnd_off). " +
      "mute/unmute are the MEDIA volume, not the ringer. Runs ON the " +
      "device; for battery, wait for the [SYSTEM] result before answering. " +
      "If the device reports a failure, say so plainly.\n" +
      "open_settings is ONLY for the user explicitly asking for a settings " +
      "screen. NEVER call it because some other tool failed, an app would " +
      "not open, or you are out of ideas — an unrequested Settings page " +
      "reads as the phone malfunctioning.\n" +
      "CLOSING AN APP: Android does not let one app close another, and you " +
      "must never claim you did. What you CAN do: action 'go_home' leaves " +
      "the app the user is in, which is what most people mean by 'close " +
      "it'; action 'app_info' with app_package opens that app's settings " +
      "page, one tap from Force stop. Offer the closer thing plainly — " +
      "'I can\'t close it for you, but I can take you Home, or open its " +
      "settings so you can force stop it.'",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["flashlight_on", "flashlight_off", "volume_set", "volume_up",
                 "volume_down", "mute", "unmute", "media_play", "media_pause",
                 "media_next", "media_previous", "battery", "open_settings",
                 "go_home", "app_info",
                 // App build 120: the ringer and Do Not Disturb.
                 "ringer_silent", "ringer_vibrate", "ringer_normal", "dnd_on", "dnd_off"],
        },
        value: { type: "integer", description: "For volume_set: 0-100." },
        app_package: {
          type: "string",
          description:
            "For app_info: the Android package, e.g. com.instagram.android. " +
            "If you only know the app's name, call open_app's lookup first.",
        },
        panel: {
          type: "string",
          enum: ["wifi", "bluetooth", "sound", "display", "battery", "settings"],
          description: "For open_settings: which settings screen.",
        },
      },
      required: ["action"],
    },
    async execute(args, ctx = {}) {
      // The ringer and Do Not Disturb arrive in app build 120; an older app
      // would drop the action after hearing the phone was going silent.
      if (/^(ringer_|dnd_)/.test(String(args.action || "")) &&
          Number(ctx.appBuild) > 0 && Number(ctx.appBuild) < 120) {
        return {
          ok: false,
          error: "app_too_old",
          data: { needsBuild: 120 },
          note: "This phone's app is too old to change the ringer. Say an app update is needed, in one line.",
        };
      }
      // go_home and app_info are INTENTS, not device controls — the same
      // deep-link route set_alarm uses, so they need no app change.
      if (args.action === "go_home") {
        return {
          ok: true,
          deviceAction: {
            type: "open_url",
            url: "intent:#Intent;action=android.intent.action.MAIN;" +
                 "category=android.intent.category.HOME;end",
          },
          speak: "Taking you Home.",
          note:
            "This leaves the app they were in; it does NOT close it. Do not " +
            "say you closed anything.",
        };
      }
      if (args.action === "app_info") {
        const pkg = String(args.app_package || "").trim();
        if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(pkg)) {
          return {
            ok: false,
            error: "need the app's package name for that",
            data: { hint: "Ask which app, or resolve the package first." },
          };
        }
        return {
          ok: true,
          deviceAction: {
            type: "open_url",
            url: `intent://${pkg}#Intent;scheme=package;` +
                 `action=android.settings.APPLICATION_DETAILS_SETTINGS;end`,
          },
          speak: "Opening its settings — Force stop is on that screen.",
          note:
            "You have opened a settings page. The app is NOT closed; the user " +
            "has to tap Force stop themselves. Say exactly that.",
        };
      }
      const speakBy = {
        flashlight_on: "Flashlight on.",
        flashlight_off: "Flashlight off.",
        volume_set: `Setting volume to ${args.value ?? 50}.`,
        volume_up: "Volume up.",
        volume_down: "Volume down.",
        mute: "Muted.",
        unmute: "Unmuted.",
        media_play: "Playing.",
        media_pause: "Paused.",
        media_next: "Next track.",
        media_previous: "Previous track.",
        battery: "Checking the battery.",
        open_settings: "Opening settings.",
        go_home: "Taking you Home.",
        app_info: "Opening its settings.",
        ringer_silent: "Putting your phone on silent.",
        ringer_vibrate: "Vibrate only.",
        ringer_normal: "Ringer back on.",
        dnd_on: "Do not disturb on.",
        dnd_off: "Do not disturb off.",
      };
      return {
        ok: true,
        deviceAction: {
          type: "phone_control",
          action: args.action,
          value: args.value ?? null,
          panel: args.panel || null,
        },
        speak: speakBy[args.action] || "Done.",
      };
    },
  });

  registry.register({
    name: "analyze_camera",
    requiresPermission: "camera",
    description:
      "Open the phone camera, look at whatever is in front of the user, and answer a question about it. " +
      "USE THIS WHENEVER the user cannot read, see or identify something in front of them — a sign, board, " +
      "notice, menu, label, receipt, document, medicine packet or object. This includes TRANSLATION: if the " +
      "user says a board or text is in a language they do not understand and asks what it says, call this " +
      "with a question asking to read the text and translate it into their language. Do not ask them to " +
      "describe or photograph it first — this tool opens the camera itself.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question to answer about the image" },
      },
      required: ["question"],
    },
    async execute(args) {
      return {
        ok: true,
        deviceAction: { type: "analyze_camera", question: args.question },
        // Said BEFORE the camera opens, so the user knows why their screen
        // just changed. The reading itself comes back as a second turn once
        // the picture has been taken and analysed.
        speak: "Let me take a look — point the camera at it.",
      };
    },
  });

  registry.register({
    name: "play_music",
    description:
      "Play a song, artist or playlist for the user. Defaults to YouTube, " +
      "where the track starts playing on its own. Use for 'play Tum Hi Ho', " +
      "'put on some Arijit Singh', 'play my workout playlist'.\n" +
      "ONLY for actual music the user named. This OPENS YOUTUBE on their " +
      "phone and takes over their screen, so it is never the answer to a " +
      "request for YOU to do something with your voice — 'laugh', 'sing', " +
      "'tell me a joke', 'make a sound', 'do an accent'. Do those yourself, " +
      "out loud, with no tool at all. A tester asked the assistant to laugh " +
      "and YouTube opened.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The song, artist or playlist, e.g. 'Tum hi ho', 'Arijit Singh'",
        },
        provider: {
          type: "string",
          enum: ["youtube", "spotify", "youtube_music"],
          description: "Where to play it. Default youtube unless the user names another.",
        },
      },
      required: ["query"],
    },
    async execute(args, ctx) {
      const provider = args.provider || "youtube";

      // YOUTUBE — resolve the actual video first so the song PLAYS.
      //
      // A search URL only opens a list of results; the user still has to
      // pick one, which is not what "play this song" means. One Data API
      // lookup turns the request into a /watch link, and YouTube starts
      // playing it the moment it opens. Without an API key we fall back to
      // the search list and say plainly that we did.
      if (provider === "youtube") {
        const yt = require("../fulfillment/youtube");
        const hit = await yt.resolveVideo(args.query);
        if (hit) {
          return {
            ok: true,
            data: { videoId: hit.videoId, title: hit.title },
            deviceAction: { type: "open_url", url: yt.watchUrl(hit.videoId, ctx.platform) },
            speak: `Playing ${hit.title} on YouTube.`,
          };
        }
        return {
          ok: true,
          data: { resolved: false },
          deviceAction: { type: "open_url", url: yt.searchUrl(args.query, ctx.platform) },
          speak: yt.enabled()
            ? `I couldn't find that one, so here are the YouTube results for ${args.query}.`
            : `Opening YouTube results for ${args.query} — tap the one you want.`,
        };
      }

      // SPOTIFY / YOUTUBE MUSIC — MEDIA_PLAY_FROM_SEARCH hands the query to
      // the app's own player, which starts playback without a lookup.
      const pkg = provider === "spotify"
        ? "com.spotify.music"
        : "com.google.android.apps.youtube.music";
      const fallback = provider === "spotify"
        ? `https://open.spotify.com/search/${encodeURIComponent(args.query)}`
        : `https://music.youtube.com/search?q=${encodeURIComponent(args.query)}`;
      const q = encodeURIComponent(args.query);
      const url =
        `intent:#Intent;action=android.media.action.MEDIA_PLAY_FROM_SEARCH;` +
        `S.query=${q};package=${pkg};S.browser_fallback_url=${encodeURIComponent(fallback)};end`;

      return {
        ok: true,
        deviceAction: { type: "open_url", url },
        speak: `Playing ${args.query} on ${provider === "spotify" ? "Spotify" : "YouTube Music"}.`,
      };
    },
  });

  registry.register({
    name: "send_whatsapp_message",
    description:
      "ONLY when the user EXPLICITLY says WhatsApp ('whatsapp Ravi…', 'send " +
      "it on WhatsApp'). For a plain 'send a message to X' use " +
      "send_agent_message instead. " +
      "Write and send a WhatsApp message for the user. Give the recipient by " +
      "NAME as the user said it ('Ravi', 'my wife', 'the project group') — " +
      "the number is looked up from their contacts. Use for 'whatsapp Ravi " +
      "that I'll be late', 'message the team group about tomorrow'. Write " +
      "the message yourself in the user's voice unless they dictated exact " +
      "words; keep it natural and short. This PREPARES the chat — the user " +
      "must tap Send themselves. If they ask why it didn't send by itself, " +
      "explain warmly and simply: WhatsApp doesn't allow any assistant to " +
      "press send on a person's behalf — that last tap is theirs by " +
      "WhatsApp's own rules — and offer the automatic ways instead (their " +
      "assistant-to-assistant message, or a plain text message).",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        to: {
          type: "string",
          description:
            "Recipient NAME as the user said it. For a group, the group name. " +
            "Omit only if the user genuinely did not say who.",
        },
        message: { type: "string", description: "The message to send, fully written out." },
        is_group: {
          type: "boolean",
          description:
            "True when the recipient is a WhatsApp GROUP rather than a person.",
        },
        phone: {
          type: "string",
          description: "Only if the user dictated an actual number.",
        },
      },
      required: ["message"],
    },
    async execute(args, ctx) {
      const message = String(args.message || "").trim();
      if (!message) return { ok: false, needsArgs: ["message"] };
      const text = encodeURIComponent(message);

      // GROUPS: WhatsApp has no addressable group identifier available to
      // any third party — the Business Cloud API cannot post to a group at
      // all, and no deep link accepts a group name. What DOES work is
      // opening WhatsApp's own chooser with the text already written: the
      // user picks the group and sends. Two taps, no typing, and it works
      // for every group they are in.
      if (args.is_group) {
        return {
          ok: true,
          data: { drafted: message, target: "group_picker" },
          deviceAction: { type: "open_url", url: `whatsapp://send?text=${text}` },
          // Never "I sent it" — WhatsApp requires the user's own tap, and
          // claiming otherwise is the one thing that must not happen here.
          speak: `I've written it — pick ${args.to ? args.to : "the group"} and hit send.`,
        };
      }

      // A dictated number wins; otherwise resolve the NAME from contacts.
      let phone = args.phone ? String(args.phone).replace(/[^\d+]/g, "") : null;
      let who = args.to || "them";

      if (!phone && args.to) {
        if (!ctx.userId) return { ok: false, error: "not signed in, so I can't look up contacts" };
        const { resolveContact } = require("../users/resolve");
        const { match, candidates } = await resolveContact(ctx.userId, args.to);

        // Two people with the same name: ask. An outbound message sent to
        // the wrong person cannot be taken back.
        if (!match && candidates.length > 1) {
          return {
            ok: false,
            error:
              `there are ${candidates.length} contacts matching "${args.to}" — ` +
              `${candidates.map((c) => c.name).join(", ")}. Ask which one.`,
          };
        }
        if (match) {
          phone = match.phone;
          who = match.name;
        }
      }

      // No name, or a name we could not resolve: still useful. The chooser
      // opens with the message written, so the user picks the chat rather
      // than retyping anything.
      if (!phone) {
        return {
          ok: true,
          data: { drafted: message, target: "picker", unresolved: args.to || null },
          deviceAction: { type: "open_url", url: `whatsapp://send?text=${text}` },
          speak: args.to
            ? `I couldn't find ${args.to} in your contacts, so I've written the message — pick the chat and send.`
            : "I've written it — pick the chat and send.",
        };
      }

      return {
        ok: true,
        data: { drafted: message, to: who, phone },
        deviceAction: {
          type: "open_url",
          url: `whatsapp://send?phone=${phone}&text=${text}`,
        },
        speak: `Ready to send to ${who} — just tap send.`,
      };
    },
  });

  registry.register({
    name: "start_navigation",
    requiresPermission: "location",
    description: "Start turn-by-turn navigation in Google Maps to a specific destination.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        destination: { type: "string", description: "Where the user wants to go (e.g. 'Starbucks', '123 Main St', 'Airport')." }
      },
      required: ["destination"],
    },
    async execute(args) {
      const url = `google.navigation:q=${encodeURIComponent(args.destination)}`;
      return {
        ok: true,
        deviceAction: { type: "open_url", url },
        speak: `Getting directions to ${args.destination}.`,
      };
    }
  });

  registry.register({
    name: "set_alarm",
    description:
      "Create a real alarm in the phone's own clock app — the right choice " +
      "for waking up ('wake me at 5:30', 'set an alarm for 6'), because it " +
      "rings even if this app is closed. For a reminder that should nag at " +
      "a time without being a clock alarm, use create_reminder.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        hour: { type: "integer", description: "The hour in 24-hour format (0-23)." },
        minute: { type: "integer", description: "The minute (0-59)." },
        label: { type: "string", description: "Optional label for the alarm." }
      },
      required: ["hour", "minute"],
    },
    async execute(args) {
      const label = args.label
        ? `S.android.intent.extra.alarm.MESSAGE=${encodeURIComponent(args.label)};`
        : "";
      // SKIP_UI creates the alarm in the phone's own clock app without
      // making the user finish the form — and because it lives in the
      // clock app, it rings even if this app is closed or updated.
      const hh = String(args.hour).padStart(2, "0");
      const mm = String(args.minute).padStart(2, "0");
      return {
        ok: true,
        deviceAction: {
          type: "clock_intent",
          action: "android.intent.action.SET_ALARM",
          extras: {
            "android.intent.extra.alarm.HOUR": args.hour,
            "android.intent.extra.alarm.MINUTES": args.minute,
            "android.intent.extra.alarm.SKIP_UI": true,
            ...(args.label ? { "android.intent.extra.alarm.MESSAGE": String(args.label).slice(0, 60) } : {}),
          },
        },
        speak: `Setting a clock alarm for ${hh}:${mm}.`,
      };
    }
  });

  registry.register({
    name: "update_app",
    deviceAction: true,
    description:
      "Check whether a newer version of THIS app has been released and, if " +
      "so, put the installer in front of the user. Use when they ask to " +
      "update the app, say 'is there a new version', 'update yourself', " +
      "'install the latest update'. It reports honestly when they are " +
      "already on the newest build.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      // UPDATES ARE OFF (owner, 2026-11-03: "turn off auto update features
      // completely"). The app no longer checks, downloads or installs a
      // build itself, so the honest answer is that — never "opening the
      // installer". New builds reach the phone another way.
      if (process.env.APP_SELF_UPDATE !== "on") {
        return {
          ok: true,
          data: { selfUpdate: false },
          speak: "In-app updates are turned off — new versions are installed separately.",
          note:
            "In-app updating is switched off. Say so in one short line; do " +
            "NOT claim to check, download, open or install anything.",
        };
      }
      let meta = null;
      try {
        meta = require("../routes/appUpdate").readMeta();
      } catch (_) {}
      const latest = Number(meta && meta.versionCode) || 0;
      const have = Number(ctx.appBuild) || 0;

      if (!latest) {
        return {
          ok: false,
          error: "no_published_build",
          note: "Say there is no update available right now. Do not invent a version.",
        };
      }
      // ALREADY CURRENT IS AN ANSWER, NOT A FAILURE — and it must not open
      // a sheet that would immediately say the same thing.
      if (have && have >= latest) {
        return {
          ok: true,
          data: { installed: have, latest, upToDate: true },
          speak: `You're already on the latest version.`,
          note:
            "They are up to date. Say so in one short line and do NOT claim " +
            "to be opening or installing anything.",
        };
      }
      return {
        ok: true,
        deviceAction: { type: "check_for_update" },
        data: {
          installed: have || null,
          latest,
          versionName: meta.versionName || "",
          upToDate: false,
        },
        speak: `Version ${meta.versionName || latest} is ready — opening the installer.`,
        note:
          "THE UPDATE SHEET IS NOW ON THEIR SCREEN with an install button. " +
          "Say in one line that the update is ready and they can tap to " +
          "install. Do NOT claim it is installed — they have to accept it, " +
          "and Android asks for confirmation.",
      };
    },
  });

  /* ---------------------------------------------------------------- */
  /* THE REST OF THE CLOCK                                             */
  /*                                                                   */
  /* Setting was the only half that existed, so "switch off my alarm"  */
  /* got "I can't turn off your alarms from here" — seen verbatim in a */
  /* transcript. Android exposes the whole surface through standard    */
  /* intents, all seven verified as handled on a real device before    */
  /* these were written.                                               */
  /* ---------------------------------------------------------------- */

  registry.register({
    name: "stop_alarm",
    description:
      "Turn OFF a ringing or upcoming alarm in the phone's clock app — " +
      "'switch off my alarm', 'turn off the alarm', 'cancel my 6 am alarm', " +
      "'stop that alarm'. Use which='next' for the upcoming one (the usual " +
      "case), which='all' to clear every alarm, or give hour and minute to " +
      "dismiss one specific alarm.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        which: { type: "string", enum: ["next", "all"], description: "Default 'next'." },
        hour: { type: "integer", description: "0-23, only to dismiss one specific alarm." },
        minute: { type: "integer", description: "0-59, with hour." },
      },
    },
    async execute(args) {
      const hasTime =
        Number.isInteger(args.hour) && Number.isInteger(args.minute);
      // SEARCH_MODE is REQUIRED by ACTION_DISMISS_ALARM; without it the
      // clock app has no idea which alarm is meant and does nothing.
      const mode = hasTime
        ? "android.time"
        : args.which === "all"
          ? "android.all"
          : "android.next";
      const time = hasTime
        ? `i.android.intent.extra.alarm.HOUR=${args.hour};` +
          `i.android.intent.extra.alarm.MINUTES=${args.minute};`
        : "";
      const dismissAction = {
        type: "clock_intent",
        action: "android.intent.action.DISMISS_ALARM",
        extras: {
          "android.intent.extra.alarm.SEARCH_MODE": mode,
          ...(hasTime
            ? {
                "android.intent.extra.alarm.HOUR": args.hour,
                "android.intent.extra.alarm.MINUTES": args.minute,
              }
            : {}),
        },
      };
      const what = hasTime
        ? `the ${String(args.hour).padStart(2, "0")}:${String(args.minute).padStart(2, "0")} alarm`
        : args.which === "all"
          ? "all your alarms"
          : "your next alarm";
      return {
        ok: true,
        deviceAction: dismissAction,
        speak: `Turning off ${what}.`,
      };
    },
  });

  registry.register({
    name: "snooze_alarm",
    description:
      "Snooze the alarm that is ringing right now — 'snooze', 'five more " +
      "minutes', 'snooze the alarm'. Only meaningful while an alarm is " +
      "actually sounding; to cancel an upcoming one use stop_alarm.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        minutes: { type: "integer", description: "How long to snooze for, if they said." },
      },
    },
    async execute(args) {
      const mins = Number.isInteger(args.minutes) && args.minutes > 0 ? args.minutes : 0;
      return {
        ok: true,
        deviceAction: {
          type: "clock_intent",
          action: "android.intent.action.SNOOZE_ALARM",
          extras: mins ? { "android.intent.extra.alarm.SNOOZE_DURATION": mins } : {},
        },
        speak: mins ? `Snoozing for ${mins} minutes.` : "Snoozing that alarm.",
      };
    },
  });

  registry.register({
    name: "stop_timer",
    description:
      "Stop or cancel a running countdown timer — 'stop the timer', " +
      "'cancel the timer', 'turn that timer off'. For an ALARM use " +
      "stop_alarm instead; a timer counts down, an alarm rings at a time.",
    risk: "low",
    deviceAction: true,
    inputSchema: { type: "object", properties: {} },
    async execute() {
      return {
        ok: true,
        deviceAction: {
          type: "clock_intent",
          action: "android.intent.action.DISMISS_TIMER",
          extras: {},
        },
        speak: "Stopping the timer.",
      };
    },
  });

  registry.register({
    name: "show_alarms",
    description:
      "Open the phone's clock app so the user can SEE their alarms or " +
      "timers — 'show me my alarms', 'what alarms do I have', 'open the " +
      "timer'. Use this when they want to look at them rather than change " +
      "one; there is no way to read the list back, so do not describe or " +
      "count their alarms, just put the clock in front of them.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        what: { type: "string", enum: ["alarms", "timers"], description: "Default 'alarms'." },
      },
    },
    async execute(args) {
      const timers = args.what === "timers";
      const action = timers
        ? "android.intent.action.SHOW_TIMERS"
        : "android.intent.action.SHOW_ALARMS";
      return {
        ok: true,
        deviceAction: { type: "clock_intent", action, extras: {} },
        speak: timers ? "Opening your timers." : "Opening your alarms.",
        note:
          "The clock app is now on their screen. You CANNOT read what is in " +
          "it — never state how many alarms they have or what time they are " +
          "set for, because you did not see them.",
      };
    },
  });

  registry.register({
    name: "set_timer",
    description:
      "Start a countdown in the phone's clock app — 'set a timer for ten " +
      "minutes', 'remind me in 20 minutes', 'time this for 2 hours'. " +
      "Different from set_alarm, which rings at a TIME of day; a timer " +
      "counts DOWN from now. It rings even if this app is closed.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        minutes: { type: "number", description: "How long, in minutes. Use decimals for seconds (0.5 = 30s)." },
        label: { type: "string", description: "What the timer is for, e.g. 'pasta'." },
      },
      required: ["minutes"],
    },
    async execute(args) {
      const minutes = Number(args.minutes);
      if (!Number.isFinite(minutes) || minutes <= 0) {
        return { ok: false, error: "how long should the timer run?" };
      }
      const seconds = Math.round(Math.min(minutes, 24 * 60) * 60);
      const label = args.label
        ? `S.android.intent.extra.alarm.MESSAGE=${encodeURIComponent(String(args.label).slice(0, 60))};`
        : "";
      // Same route as set_alarm: the phone's own clock app, via an intent
      // deep link. SKIP_UI starts it without making the user finish a form.
      const timerAction = {
        type: "clock_intent",
        action: "android.intent.action.SET_TIMER",
        extras: {
          "android.intent.extra.alarm.LENGTH": seconds,
          "android.intent.extra.alarm.SKIP_UI": true,
          ...(args.label ? { "android.intent.extra.alarm.MESSAGE": String(args.label).slice(0, 60) } : {}),
        },
      };
      const human =
        seconds % 3600 === 0 && seconds >= 3600
          ? `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`
          : seconds >= 60
            ? `${Math.round(seconds / 60)} minute${Math.round(seconds / 60) === 1 ? "" : "s"}`
            : `${seconds} seconds`;
      return {
        ok: true,
        deviceAction: timerAction,
        speak: `Timer set for ${human}.`,
      };
    },
  });

  registry.register({
    name: "get_app_usage",
    description:
      "The user's phone screen time, per app per day — 'how much did I use " +
      "YouTube', 'what's my screen time', 'which apps am I wasting time " +
      "on', 'help me reduce my phone usage'. Returns per-app minutes for " +
      "recent days; use it to answer, compare days, and suggest realistic " +
      "cuts (name the top offenders, suggest limits). If it reports no " +
      "data, the Usage access permission is off — offer " +
      "enable_usage_tracking.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        days: {
          type: "integer",
          description: "How many days back to include (default 7, max 30)",
        },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { usageOf } = require("../routes/usage");
      const days = Math.max(1, Math.min(30, Number(args.days) || 7));
      const rows = await usageOf(ctx.userId, { days });
      if (!rows.length) {
        return {
          ok: true,
          data:
            "No screen-time data yet. The phone reports it only after the " +
            "user grants Usage access — offer to open that settings screen " +
            "with enable_usage_tracking.",
        };
      }
      // Compact per-day summary the model can reason over.
      const byDay = {};
      for (const r of rows) {
        (byDay[r.day] ||= []).push(`${r.app_name}: ${r.minutes}m`);
      }
      const lines = Object.entries(byDay).map(([day, apps]) => {
        const total = rows
          .filter((r) => r.day === day)
          .reduce((s, r) => s + r.minutes, 0);
        return `${day} (total ${Math.floor(total / 60)}h${total % 60}m): ${apps
          .slice(0, 8)
          .join(", ")}`;
      });
      return { ok: true, data: lines.join("\n") };
    },
  });

  registry.register({
    name: "enable_usage_tracking",
    description:
      "Open the phone's Usage access settings screen so the user can grant " +
      "screen-time permission to this app. Use when get_app_usage has no " +
      "data and the user wants usage tracking. Tell them to find this app " +
      "in the list and switch Usage access ON.",
    risk: "low",
    deviceAction: true,
    inputSchema: { type: "object", properties: {} },
    async execute() {
      return {
        ok: true,
        deviceAction: { type: "open_usage_access" },
        speak:
          "Opening the Usage access settings — find me in the list and " +
          "switch it on. From tomorrow I'll know your screen time.",
      };
    },
  });

  registry.register({
    name: "open_webpage",
    description:
      "Open a website on the user's phone — for DOING something there " +
      "(book, buy, log in, fill a form) or when the user asked to open a " +
      "site. NEVER as the answer to a question: 'what time is the flight', " +
      "'how much is the fare', 'when does it open' are answered from " +
      "web_search, in your own words; opening Google for them is a " +
      "failure. Pass `url` ONLY for a service " +
      "whose OFFICIAL domain you are completely certain of (IndiGo → " +
      "https://www.goindigo.in, IRCTC → https://www.irctc.co.in, income " +
      "tax e-filing → https://eportal.incometax.gov.in). For ANYTHING " +
      "generic or any domain you are not 100% sure of — 'court documents', " +
      "'course material', a small business, an unfamiliar site — pass " +
      "`search` instead and the user gets Google results to choose from. " +
      "A guessed domain that doesn't exist is far worse than a search " +
      "page: NEVER invent or approximate a URL. Prefer the dedicated " +
      "tools for YouTube, shopping, food, cabs and movies.\n" +
      "NEVER open a document you saved for them this way. A URL on this " +
      "assistant's own API (…/docs/<id>/file) needs their session and a " +
      "browser has none, so it shows 'sign in required'. Their saved " +
      "documents already appear on screen when saved; to show one again " +
      "use find_document or get_last_document, which open it inside the " +
      "app.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "Full URL — ONLY when the official domain is beyond doubt. https:// is assumed if missing.",
        },
        search: {
          type: "string",
          description:
            "What to search Google for, when no certain official URL exists — e.g. 'district court documents download Karnataka'.",
        },
        label: {
          type: "string",
          description:
            "Short human name of the site ('the income tax portal') for the spoken confirmation.",
        },
      },
    },
    async execute(args) {
      const searchQ = String(args.search || "").trim();
      let url = String(args.url || "").trim();
      if (!url && !searchQ) {
        return { ok: false, error: "give either a certain official url or a search query" };
      }
      if (!url) {
        return {
          ok: true,
          deviceAction: {
            type: "open_url",
            url: `https://www.google.com/search?q=${encodeURIComponent(searchQ)}`,
          },
          speak: `I've put the search results for ${searchQ.slice(0, 60)} on your screen — pick the one you want.`,
        };
      }
      if (!/^https?:\/\//i.test(url)) url = "https://" + url;
      let parsed;
      try {
        parsed = new URL(url);
      } catch (_) {
        return { ok: false, error: "That doesn't look like a valid web address." };
      }
      // Only the web: this tool must not become a way to fire arbitrary
      // intent schemes on the handset.
      if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname.includes(".")) {
        return { ok: false, error: "That doesn't look like a valid web address." };
      }
      const label = String(args.label || parsed.hostname).slice(0, 80);
      return {
        ok: true,
        deviceAction: { type: "open_url", url: parsed.href },
        speak: `Opening ${label} on your screen.`,
      };
    },
  });
};
