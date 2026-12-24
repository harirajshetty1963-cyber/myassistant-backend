/**
 * BUILT-IN TOOLS: opening apps and the app's own screens.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const { VIDEO_NOTE_MIN_BUILD } = require("./builtins.shared");

module.exports = function register() {
  registry.register({
    name: "open_app",
    description:
      "Open an app on the user's phone, optionally straight at a PERSON'S " +
      "PROFILE or a search — 'open Instagram', 'open the Prime Minister's " +
      "Instagram', 'show me Virat Kohli on X', 'open WhatsApp'. This DOES " +
      "open the app on their phone; say you're opening it.\n" +
      "NOT FOR PICTURES: 'show me a picture/image/photo of X' is " +
      "show_pictures (Google Images); search results are show_search_results. Use open_app only " +
      "when the user NAMED the app (Instagram, YouTube, Google…).\n" +
      "YOUTUBE VIDEO REQUESTS: for 'open/play/show me a video of X' or " +
      "'search YouTube for X', set app='youtube' and put the full subject " +
      "in query. This opens YouTube video search results for that subject. " +
      "Do NOT omit query or treat a video subject as a channel/profile. " +
      "Only use person/handle for an explicitly requested YouTube channel.\n" +
      "OPENING SOMEONE'S PROFILE: put their NAME in `person`, exactly as " +
      "the user said it. Works for ANYONE — a head of state, a cricketer, " +
      "a regional actor, a friend. The handle is established from the live " +
      "profile page, which is what makes it THEIR account and not a " +
      "namesake's. DO NOT GUESS A HANDLE: a remembered username opens a " +
      "stranger's profile while saying the person's name.\n" +
      "Only pass `handle` when the USER themselves said the username " +
      "('open @virat.kohli'). If the lookup cannot find them the tool falls " +
      "back to a search page, which is correct — showing a choice beats " +
      "confidently opening a stranger.\n" +
      "MAPS: for 'what is near me' questions use find_places_nearby, which " +
      "finds the actual places AND opens the map. app=maps here is for " +
      "'open Maps' and for showing one named place. Never for a metro, " +
      "rail or bus ROUTE map or a timetable — Maps cannot show a system " +
      "map, so those go to web_search + save_web_document.\n" +
      "THE APP MUST BE ONE OF THE LISTED VALUES. For anything else the user " +
      "names — Swiggy, Zomato, Uber, Ola, BookMyShow, Blinkit — use " +
      "open_named_app instead. Never substitute a different app from this " +
      "list, and never say you opened one you did not.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        app: {
          type: "string",
          enum: ["instagram", "facebook", "x", "linkedin", "whatsapp", "maps",
                 "gmail", "google_images", "google", "youtube", "spotify"],
        },
        person: {
          type: "string",
          description:
            "The PERSON'S NAME as the user said it. Preferred over " +
            "handle: the real username is established from the profile " +
            "page, so it opens the right person and not a namesake.",
        },
        handle: {
          type: "string",
          description:
            "Only when the USER gave the username themselves ('open " +
            "@virat.kohli'). Never a username you remembered — use `person`.",
        },
        query: {
          type: "string",
          description:
            "What to SEARCH for. Use only when there is no specific person, " +
            "or when you do not know their handle.",
        },
      },
      required: ["app"],
    },
    async execute(args, ctx = {}) {
      const q = String(args.query || "").trim();
      const enc = encodeURIComponent(q);
      const app = args.app;
      // Video subjects are searches, not channel handles. Use YouTube's
      // Android intent URL so the installed YouTube app receives and keeps
      // the search query instead of sometimes dropping it on its home feed.
      const spokenYoutubeSubject = app === "youtube"
        ? String(ctx.userText || "").match(
          /\b(?:open|play|show|find|search(?:\s+for)?)\s+(?:me\s+)?(?:a\s+|the\s+)?(?:youtube\s+)?videos?\s+(?:of|about|on|for)\s+(.+?)\s*[.!?]*$/i,
        )?.[1]?.trim()
        : "";
      const youtubeQuery = q || (app === "youtube"
        ? String(args.person || spokenYoutubeSubject || "").trim()
        : "");
      if (app === "youtube" && youtubeQuery) {
        const yt = require("../fulfillment/youtube");
        const url = yt.searchUrl(youtubeQuery, ctx.platform);
        return {
          ok: true,
          data: { url, mode: "search", handle: null },
          deviceAction: { type: "open_url", url },
          speak: `Opening YouTube results for ${youtubeQuery}.`,
        };
      }
      // A handle the USER typed or spoke wins. Failing that, a single-token
      // query IS a handle — "open instagram someusername" arrives that way.
      const raw = String(args.handle || "").trim().replace(/^@/, "");
      let unverified = false;
      let handle = /^[a-z0-9._]{2,30}$/i.test(raw)
        ? raw
        : /^@?[a-z0-9._]{2,30}$/i.test(q) && !/\s/.test(q)
          ? q.replace(/^@/, "")
          : "";

      // LOOK THE PERSON UP RATHER THAN TRUSTING A REMEMBERED USERNAME.
      // A guessed handle opens a stranger's profile while saying the
      // person's name — the failure this resolves. A name with a space in
      // it is a person, not a username, so it is resolved too.
      const person =
        String(args.person || "").trim() || (/\s/.test(q) ? q : "");
      if (person) {
        // resolveVerified, not resolve: it CHECKS each candidate against
        // the live profile page rather than trusting a search snippet or a
        // remembered username, and picks the biggest account whose page
        // actually carries the person's name. That is what separates the
        // actress (1M followers) from the two strangers who share her
        // name, and it needs no search quota — which matters, because the
        // search was rate-limited and answering with Wikipedia articles
        // about a different woman.
        const sh = require("./socialHandles");
        const found = await sh.resolveVerified(person, args.app, ctx).catch(() => null);
        // The looked-up handle wins over anything remembered.
        if (found) handle = found;
        else if (raw && !args.person) handle = raw;
        else handle = "";  // no confident match → fall through to search
        // WAS THE PAGE ACTUALLY CHECKED? Instagram answers this server 429
        // — datacenter ranges are rate-limited — so on production the
        // profile cannot be read and the "biggest matching account wins"
        // ranking never runs. A handle from a search snippet is a decent
        // guess, not a confirmed identity, and the reply must not present
        // it as one.
        unverified = Boolean(handle) && sh.inspectionBlocked(args.app);
      }

      // Web URLs, not app-scheme links: Android hands these to the installed
      // app when it is there and to the browser when it is not, so the user
      // never lands on a dead "can't open" screen.
      //
      // A PROFILE URL OPENS THE PROFILE; a search URL mostly does not.
      // Instagram has no external search deep link at all — handing it one
      // opens the home feed, which is what testers kept reporting as "it
      // only opens Instagram". So every platform that has a profile URL
      // shape now gets one when a handle is known, and only falls back to
      // search when it is not.
      const PROFILE = {
        instagram: (h) => `https://www.instagram.com/${h}/`,
        x: (h) => `https://x.com/${h}`,
        facebook: (h) => `https://www.facebook.com/${h}`,
        linkedin: (h) => `https://www.linkedin.com/in/${h}`,
        youtube: (h) => `https://www.youtube.com/@${h}`,
        spotify: null, // spotify handles are opaque ids, not usernames
      };
      const SEARCH = {
        instagram: (t) =>
          // Google image results scoped to the site, NOT Instagram's own
          // /explore/search/keyword/?q=.
          //
          // That path is real and the Android app does claim it — but the
          // app IGNORES the query and opens on Reels, which was checked on
          // a device and is worse than useless: the user asked for a
          // person and got a video feed. Image results scoped to
          // instagram.com at least show the person, with their profile a
          // tap away.
          `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(t + " site:instagram.com")}`,
        facebook: (t) => `https://www.facebook.com/search/top?q=${encodeURIComponent(t)}`,
        x: (t) => `https://x.com/search?q=${encodeURIComponent(t)}`,
        linkedin: (t) => `https://www.linkedin.com/search/results/all/?keywords=${encodeURIComponent(t)}`,
        maps: (t) => `https://www.google.com/maps/search/${encodeURIComponent(t)}`,
        // udm=2 is Google's CURRENT images tab. The old tbm=isch lands on
        // the normal web results page on mobile, which is exactly what
        // "show me images of a golden duck" produced (2026-09-20). Both
        // are sent: udm wins where it is honoured, tbm covers the rest.
        google_images: (t) =>
          `https://www.google.com/search?q=${encodeURIComponent(t)}&udm=2&tbm=isch`,
        google: (t) => `https://www.google.com/search?q=${encodeURIComponent(t)}`,
        youtube: (t) => `https://www.youtube.com/results?search_query=${encodeURIComponent(t)}`,
        spotify: (t) => `https://open.spotify.com/search/${encodeURIComponent(t)}`,
      };
      const HOME = {
        instagram: "https://www.instagram.com/",
        facebook: "https://www.facebook.com/",
        x: "https://x.com/",
        linkedin: "https://www.linkedin.com/",
        whatsapp: "https://web.whatsapp.com/",
        maps: "https://www.google.com/maps",
        gmail: "https://mail.google.com/",
        google_images: "https://www.google.com/",
        google: "https://www.google.com/",
        youtube: "https://www.youtube.com/",
        spotify: "https://open.spotify.com/",
      };

      if (!HOME[app]) return { ok: false, error: `unknown app ${app}` };

      let url;
      let mode;
      // SEARCH FOR THE PERSON WHEN THE HANDLE COULD NOT BE FOUND.
      //
      // This used to require `query`, which the model does not send when
      // it sends `person` — so a failed lookup opened Instagram's HOME
      // FEED — reported as "it just opens Instagram, but I can't find
      // their profile". The fallback was throwing away the one thing the
      // user had told us: the person's name.
      const searchFor = q || require("./socialHandles").cleanName(person || "");
      if (handle && PROFILE[app]) {
        url = PROFILE[app](handle);
        mode = "profile";
      } else if (searchFor && SEARCH[app]) {
        url = SEARCH[app](searchFor);
        mode = "search";
      } else {
        url = HOME[app];
        mode = "home";
      }

      const label = app === "google_images" ? "image search" : app;
      // Say what will ACTUALLY appear. Promising "their profile"
      // and delivering the app's home feed is the kind of small lie that
      // erodes trust.
      // `searchFor`, not `q`: when the lookup failed we searched for the
      // PERSON, and saying "here are 's Instagram photos" — which is what
      // the old template produced with an empty query — is worse than
      // saying nothing.
      const who = searchFor || person || q;
      const speak =
        mode === "profile"
          ? unverified
            ? `Opening @${handle} on ${label} — I couldn't confirm it's the right one, so check the name.`
            : `Opening ${handle}'s ${label} profile.`
          : mode === "search"
            ? app === "instagram"
              ? who
                ? `I couldn't pin down ${who}'s exact account, so I've opened Instagram's search for them — tap the right one.`
                : "I've opened Instagram's search."
              : who
                ? `Opening ${label} for ${who}.`
                : `Opening ${label}.`
            : `Opening ${label}.`;

      return {
        ok: true,
        data: { url, mode, handle: handle || null },
        deviceAction: { type: "open_url", url },
        speak,
        // The old note told the model to "call this again with handle set
        // if you know their username" — i.e. to guess, which is what
        // opened a namesake's account. It must not retry from
        // memory; the lookup already tried and could not confirm.
        note:
          mode === "profile" && unverified
            ? `The profile page could not be read from this server, so @${handle} ` +
              `comes from a web search and is NOT confirmed. Say you have opened ` +
              `it but could not verify it is the right account, in one short ` +
              `clause. Do NOT state it is theirs as fact.`
          : mode === "search" && PROFILE[app]
            ? `This is a SEARCH, not ${who || "their"} profile: the username ` +
              `could not be confirmed. Do NOT call this again with a handle ` +
              `you remember — a guessed username opens a stranger's account. ` +
              `Tell the user you could not confirm which account is theirs ` +
              `and that the results are on screen to pick from.`
            : undefined,
      };
    },
  });

  registry.register({
    name: "set_app_theme",
    description:
      "Change how the APP ITSELF looks — 'switch to dark mode', 'make it " +
      "light', 'turn on dark theme'. This is the assistant app's own " +
      "appearance, not the phone's system theme. The app has two themes, " +
      "light (the default) and dark; there is no automatic mode.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["dark", "light"],
          description: "dark or light.",
        },
      },
      required: ["mode"],
    },
    async execute(args) {
      const mode = String(args.mode || "").toLowerCase().trim();
      if (!["dark", "light"].includes(mode)) {
        return { ok: false, error: `"${args.mode}" is not a theme I can set` };
      }
      return {
        ok: true,
        deviceAction: { type: "set_theme", mode },
        speak: `Switched to ${mode} mode.`,
      };
    },
  });

  // MEETING RECORDER. Owner's pick, 2026-09-23. The phone records the
  // whole meeting; the server writes minutes — summary, decisions, action
  // items, a follow-up — and files the user's own tasks as promises.
  registry.register({
    name: "record_meeting",
    // The recorder screen ships in app build 103; older apps would drop
    // the action after the assistant had said it was recording.
    minAppBuild: 103,
    description:
      "Start recording a MEETING to get minutes afterwards — 'record this " +
      "meeting', 'take notes of this meeting', 'start meeting minutes'. " +
      "Opens the meeting recorder and starts at once; when they stop it, " +
      "the minutes (summary, decisions, action items, follow-up message, " +
      "shareable PDF) are ready a few minutes later with a notification. " +
      "Say it is recording and to tap Stop when the meeting ends.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What the meeting is, if they said. Optional." },
        participants: { type: "string", description: "Who is in it, if they said. Optional." },
      },
    },
    async execute(args) {
      return {
        ok: true,
        deviceAction: {
          type: "open_app_screen",
          screen: "meeting_recorder",
          title: String(args.title || "").slice(0, 120),
          participants: String(args.participants || "").slice(0, 200),
        },
        speak: "Recording the meeting — tap Stop when it ends and I'll write up the minutes.",
      };
    },
  });

  // BUSINESS CARD SCANNER. Owner's pick, 2026-09-23 (people/card.js).
  registry.register({
    name: "scan_business_card",
    minAppBuild: 103,
    description:
      "Scan a BUSINESS / VISITING CARD — 'scan this visiting card', 'save " +
      "this card', 'add this card to my contacts'. Opens the camera; the " +
      "card's name, designation, company, phone, email and website are " +
      "saved as a person, the photo is kept in their documents, and the " +
      "app offers to add them to the phone's contacts and send a 'nice " +
      "meeting you' on WhatsApp.",
    risk: "low",
    deviceAction: true,
    inputSchema: { type: "object", properties: {} },
    async execute() {
      return {
        ok: true,
        deviceAction: { type: "scan_business_card" },
        speak: "Opening the camera — hold the card flat and fill the frame.",
      };
    },
  });

  registry.register({
    name: "open_app_screen",
    description:
      "Open a screen INSIDE this assistant app — 'open the news', 'open my " +
      "calendar', 'open my reminders', 'open my settings', 'show my " +
      "documents', 'open my shopping list'. Use this for the app's OWN " +
      "screens, and FIRST whenever 'open X' names one of them: 'open the " +
      "calendar' is THIS app's calendar (never Google Calendar, never a " +
      "calendar app, never 'not connected').\n" +
      "Not for other apps on the phone (use open_named_app or open_app), " +
      "and not for the phone's system settings (use phone_control).",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        screen: {
          type: "string",
          enum: [
            "settings", "home", "hub", "chat",
            "documents", "clients", "stocks",
            "diagnostics", "mcp", "meetings", "reminders", "call_notes",
            "news", "focus", "avatar_identity", "connected_apps", "shortcuts",
            "shopping_list", "calendar", "voice_settings", "jyotish",
          ],
          description:
            "settings = the assistant's own settings (voice, name, theme). " +
            "home/hub/chat are the main tabs. focus = the focus timer. " +
            "news = the News screen, only when they ask to OPEN it — for " +
            "'what's the news' use show_news. avatar_identity = Send " +
            "messages as you (their recorded video for video notes). " +
            "connected_apps = link or unlink their Google account and mail. " +
            "shortcuts = their saved shortcuts (build 120). " +
            "shopping_list = their shopping list " +
            "(build 124). calendar = this app's calendar: their events, " +
            "reminders and holidays (build 140). voice_settings = choose the " +
            "assistant's voice: hear each voice's sample and pick one ('open " +
            "voice settings', 'change your voice', 'I want a different voice'; " +
            "build 163). Opening it ENDS this conversation, so say one short line " +
            "first, e.g. 'Opening voice settings.' jyotish = the Vedic horoscope: " +
            "their kundli, dasha and readings ('open my kundli', 'show my chart'). The " +
            "rest are feature screens.",
        },
      },
      required: ["screen"],
    },
    async execute(args, ctx = {}) {
      const screen = String(args.screen || "").toLowerCase().trim();
      const ALLOWED = [
        "settings", "home", "hub", "chat", "documents", "clients",
        "stocks", "diagnostics", "mcp", "meetings", "reminders",
        "call_notes", "news", "focus", "avatar_identity", "connected_apps", "shortcuts",
        "shopping_list", "calendar", "voice_settings", "jyotish",
      ];
      if (!ALLOWED.includes(screen)) {
        return { ok: false, error: `I don't have a screen called "${args.screen}"` };
      }
      // Focus arrives in app build 111; an older app would report "not
      // available" after hearing that it was opening. (Momentum — the
      // streak, Today's 3, habits — was removed on 2026-09-29.)
      const build = Number(ctx.appBuild) || 0;
      // The voice picker by voice arrives in build 163 (2026-10-06).
      if (screen === "voice_settings" && build < 163) {
        return { ok: false, error: "that screen needs the latest app update — say so, and that the voice can be changed in Settings" };
      }
      if (screen === "focus" && build && build < 111) {
        return { ok: false, error: "that screen needs the latest app update — say so" };
      }
      // The video recorder for "Send messages as you" arrives in build 118.
      // The Shortcuts screen arrives in build 120.
      if (screen === "shortcuts" && build < 120) {
        return { ok: false, error: "that screen needs the latest app update — say so" };
      }
      if (screen === "avatar_identity" && build < VIDEO_NOTE_MIN_BUILD) {
        return { ok: false, error: "that screen needs the latest app update — say so" };
      }
      // Connected apps arrives in build 120.
      if (screen === "connected_apps" && build < 120) {
        return { ok: false, error: "that screen needs the latest app update — say so" };
      }
      // The shopping list screen arrives in build 124; an unknown build counts as old.
      // The calendar screen opens by voice from build 140.
      if (screen === "calendar" && build < 140) {
        return { ok: false, error: "that screen needs the latest app update — say so" };
      }
      if (screen === "shopping_list" && build < require("../shopping").APP_BUILD) {
        return { ok: false, error: "that screen needs the latest app update — say so" };
      }
      // The News screen arrives in build 111. An older app would report
      // "that screen is not available", so it gets the voice deck — the
      // news it CAN show — instead.
      if (screen === "news" && !(Number(ctx.appBuild) >= 111)) {
        const news = require("./news");
        try {
          const out = await news.feed({ count: 10 });
          if (out.items.length) {
            news.rememberShown(ctx.userId, out.topic, out.items);
            return {
              ok: true,
              deviceAction: { type: "show_news", topic: out.topic, items: out.items },
              speak: "Here are today's headlines.",
              note:
                "The headlines are on their screen. Read ONLY the top two or " +
                "three in your own words; do not read URLs or source names.",
            };
          }
        } catch (_) { /* reported below */ }
        return { ok: false, error: "the news could not be fetched just now" };
      }
      const LABEL = {
        settings: "your settings", home: "Home", hub: "the Hub", chat: "your messages",
        documents: "your documents", clients: "your clients",
        stocks: "your stocks",
        diagnostics: "diagnostics", mcp: "your connected servers",
        meetings: "your meetings", reminders: "your reminders",
        call_notes: "your call notes", news: "the news",
        momentum: "your Momentum page", focus: "the focus timer",
        avatar_identity: "Send messages as you",
        connected_apps: "Connected apps",
        shortcuts: "your shortcuts",
        shopping_list: "your shopping list",
        calendar: "your calendar",
        voice_settings: "voice settings",
      };
      return {
        ok: true,
        deviceAction: { type: "open_app_screen", screen },
        speak: `Opening ${LABEL[screen]}.`,
      };
    },
  });

  registry.register({
    name: "open_named_app",
    description:
      "OPEN ANY APP INSTALLED ON THE USER'S PHONE, by the name they used — " +
      "'open Swiggy', 'open BigBasket', 'open Uber', 'open PhonePe', 'open " +
      "my banking app'. USE THIS FIRST for any plain 'open X' request — " +
      "EXCEPT when X is one of this assistant's own screens (news, " +
      "calendar, reminders, shopping list, documents, meetings, settings, " +
      "clients, focus, shortcuts): those are open_app_screen.\n" +
      "THERE IS NO LIST. The phone looks up what it actually has installed " +
      "and opens it, so do NOT refuse because an app sounds unfamiliar — " +
      "pass the name through and let the phone answer. Only if it comes " +
      "back saying the app is not installed do you tell the user that.\n" +
      "Do NOT substitute a different app. Opening YouTube when the user " +
      "asked for Swiggy is worse than admitting you could not.\n" +
      "IF IT IS NOT INSTALLED the phone opens its page in the app store. " +
      "'open X', 'download X', 'install X' and 'get X' all go through this " +
      "tool. INSTALLING IS THE USER'S WORD: set install true only when they " +
      "asked to install / download / get the app, or said yes to installing " +
      "it — then the phone installs it and opens it. For a plain 'open X' " +
      "leave install false: if it comes back not installed, ask ONE " +
      "question — \"It isn't installed — want me to install it?\" — and on " +
      "yes call this again with install true. Say 'the app store', never a " +
      "store's brand name. Never answer 'open Swiggy' with the website.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        app: {
          type: "string",
          description:
            "The app's name exactly as the user said it — 'Swiggy', " +
            "'BigBasket', 'PhonePe'. Free text; any installed app works.",
        },
        install: {
          type: "boolean",
          description:
            "true only when the user asked to install / download / get the app, " +
            "or said yes to installing it.",
        },
        store_if_missing: {
          type: "boolean",
          description:
            "Kept for older callers; the app store fallback now applies to every request.",
        },
      },
      required: ["app"],
    },
    async execute(args, ctx) {
      const deeplinks = require("../fulfillment/deeplinks");
      const asked = String(args.app || "").trim();
      if (!asked) return { ok: false, error: "no app was named" };

      // A SOCIAL HANDLE IS NOT AN APP (client's phone, 2026-10-01: the
      // model asked the phone to open an Instagram username as an app,
      // and the user heard "I couldn't open that on your phone").
      // A lowercase token with an underscore, dot or digit and no spaces
      // that resolves to no known provider is an Instagram profile.
      if (/^@?[a-z0-9][a-z0-9._]{2,29}$/.test(asked) && /[._0-9]/.test(asked) &&
          !require("../fulfillment/deeplinks").resolveAppName(asked)) {
        const handle = asked.replace(/^@/, "");
        const openApp = registry.get("open_app");
        if (openApp) return openApp.execute({ app: "instagram", query: handle }, ctx);
      }

      // "OPEN THE CALENDAR / THE NEWS" is this app's own screen, unless they
      // name another app (owner, 2026-09-30: it opened other apps, or said
      // Google Calendar was not connected).
      const own = {
        calendar: "calendar", diary: "calendar", schedule: "calendar", agenda: "calendar",
        news: "news", headlines: "news", reminders: "reminders",
        "shopping list": "shopping_list", documents: "documents", meetings: "meetings",
      };
      const plain = asked.toLowerCase().replace(/^(my|the)\s+/, "").replace(/\s+(app|screen|page)$/, "");
      if (own[plain] && Number(ctx.appBuild) >= 140) {
        return registry.get("open_app_screen").execute({ screen: own[plain] }, ctx);
      }

      // "DOWNLOAD SWIGGY" MUST NEVER TAKE THE DEEP LINK.
      //
      // 2026-09-21, his report: asked to download Swiggy, the app opened
      // the Swiggy WEBSITE. The model had done its part — the ledger
      // shows open_named_app{app:"Swiggy", store_if_missing:true} — and
      // this function threw the flag away, because a known provider was
      // short-circuited to its intent:// deep link two lines before
      // store_if_missing was ever read. The deep link's whole trick is a
      // browser fallback, so an app they do not have resolves to its home
      // page: precisely the wrong answer to "install this".
      //
      // Wanting to INSTALL an app is a question only the phone can
      // answer — is it here? — so that request always goes to
      // open_any_app, which looks, opens it if it is there, and goes to
      // the Play Store if it is not. A plain "open X" keeps the deep
      // link, which has always worked.
      // OPEN MEANS THE APP. Owner, 2026-09-23: "when I say open swiggy
      // it opens website… check swiggy is present, if not then open
      // playstore… and then open that app". A known provider used to be
      // short-circuited to its intent:// deep link, whose browser fallback
      // turned "not installed" into the website. On Android the PHONE now
      // always decides: open it if it is there; if not, the Play Store —
      // the exact listing when the package is known — and the app offers
      // to open it once installed. iOS has no package list to ask; its
      // universal link still opens the app when present.
      const key = deeplinks.resolveAppName(asked);
      const known = key ? deeplinks.PROVIDERS[key] : null;
      const label = known ? known.label : asked;
      const build = Number(ctx.appBuild) || 0;
      const OPEN_ANY_APP_FROM = 34;
      const oldBuild = build > 0 && build < OPEN_ANY_APP_FROM;
      if (ctx.platform === "ios" || (known && oldBuild)) {
        const link = deeplinks.launch({ name: asked, platform: ctx.platform });
        if (link) {
          return {
            ok: true,
            deviceAction: { type: "open_url", url: link.url },
            speak: `Opening ${link.label}.`,
          };
        }
      }
      // AN OLD APP CANNOT DO THIS, AND MUST NOT BE TOLD IT DID.
      //
      // open_any_app is handled from build 34. An older app receives an
      // event type it has no case for, ignores it in silence — and the
      // tool has already said "Opening it." That is a false claim the
      // claim checker cannot catch, because the tool really did run.
      //
      // Builds that predate version reporting send 0, so unknown counts as
      // too old: guessing in the other direction produces exactly the
      // silent failure this avoids.
      // UNKNOWN IS NOT OLD.
      //
      // Treating a missing build as 0 meant a dropped X-App-Build header
      // was indistinguishable from an ancient install, and the client —
      // who updates diligently — was told his app was too old on every
      // single turn. The app-side race that dropped that header is fixed,
      // but a header can always go missing, and the cost of the two
      // mistakes is not symmetric: refusing someone who can do it is a
      // visible, repeated insult, while attempting it on a phone that
      // cannot now ends in an honest device_result failure the assistant
      // reports. So only a build we actually KNOW to be too old is
      // refused.
      if (oldBuild) {
        return {
          ok: false,
          error: "app_too_old",
          data: {
            asked,
            hint:
              `This phone's app is too old to open ${asked} by name. Do NOT ` +
              `tell them to go and update it themselves — call update_app, ` +
              `which puts the installer on their screen, and say in one line ` +
              `that you need a newer version first and it is ready to ` +
              `install. Never claim ${asked} opened.`,
          },
        };
      }
      // THE PHONE DECIDES. There is no list here to be missing from — the
      // app matches the spoken name against what is installed and reports
      // back. It says "opening" rather than "opened" because the receipt
      // has not arrived yet; if the app is not there, the phone reports a
      // failure and the assistant is corrected.
      // INSTALL ONLY ON THE OWNER'S WORD (owner, 2026-09-24: "install any
      // app … only when user allows it"). A plain "open X" used to press
      // Install on its own when X was missing. Now `install` says whether
      // they asked; without it the phone only opens the store page and the
      // assistant asks once. A build-104 app ignores the field and behaves
      // exactly as before.
      const install = args.install === true || args.install === "true";
      return {
        ok: true,
        deviceAction: {
          type: "open_any_app",
          name: label,
          pkg: known ? known.pkg : "",
          // Every request: an app they do not have goes to the store.
          store_if_missing: true,
          install,
        },
        speak: install
          ? `Getting ${label} — I'll open it if it's already on your phone, or install it from the app store.`
          : `Opening ${label}.`,
      };
    },
  });

  // UNINSTALL ANY APP — owner, 2026-09-24: "install any app, delete any …
  // only when user allows it". The phone opens Android's own "uninstall
  // this app?" confirmation for the app they named; the app leaves only
  // when THEY tap OK there. The assistant's hands never touch that dialog
  // (the installer is on the never-act list on both ends), so that tap IS
  // the permission — no extra "are you sure" first.
  registry.register({
    name: "uninstall_app",
    minAppBuild: 105,
    description:
      "UNINSTALL (DELETE / REMOVE) AN APP from the user's phone — 'uninstall " +
      "Candy Crush', 'delete Instagram', 'remove the Facebook app', 'get rid " +
      "of TikTok'. Opens Android's own uninstall confirmation for the app " +
      "they named; it is removed only when they confirm there, so call it at " +
      "once — do not ask 'are you sure' first. The phone reports whether the " +
      "app really went. Apps that came with the phone cannot be uninstalled; " +
      "their App info page opens instead so they can disable them. To " +
      "INSTALL an app use open_named_app.",
    risk: "medium",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        app: { type: "string", description: "The app's name exactly as the user said it." },
      },
      required: ["app"],
    },
    async execute(args, ctx) {
      const asked = String(args.app || "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!asked) return { ok: false, needsArgs: ["app"] };
      if (ctx.platform === "ios") {
        return { ok: false, error: "iPhones don't let an app remove other apps — press and hold its icon, then Remove App" };
      }
      const deeplinks = require("../fulfillment/deeplinks");
      const known = deeplinks.PROVIDERS[deeplinks.resolveAppName(asked) || ""] || null;
      const label = known?.label || asked;
      return {
        ok: true,
        data: { app: label, needs_owner_tap: true },
        deviceAction: { type: "uninstall_app", name: asked, pkg: known?.pkg || "" },
        speak: `Opening the uninstall screen for ${label} — tap Uninstall there to remove it.`,
      };
    },
  });

  registry.register({
    name: "open_service_app",
    description:
      "Open a shopping or grocery app for the user — Blinkit, Zepto, Amazon, " +
      "Flipkart, MakeMyTrip, YouTube — searching for something if given. " +
      "For food delivery use order_food, for cabs use book_ride, for cinema " +
      "tickets use book_movie_tickets: those resolve the real target first.\n" +
      "THE SERVICE MUST BE ONE OF THE LISTED VALUES. If the user named " +
      "anything else — Swiggy, Zomato, Uber, Ola, BookMyShow — use " +
      "open_named_app. NEVER pick the nearest value from this list instead: " +
      "asked for Swiggy, this tool was called with 'youtube' and the user " +
      "was told YouTube was opening. That is worse than doing nothing.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        service: {
          type: "string",
          enum: ["blinkit", "zepto", "amazon", "flipkart", "makemytrip", "youtube"],
          description: "The service provider requested.",
        },
        query: {
          type: "string",
          description: "What to search for, e.g. 'milk', 'iphone 15'. Omit to just open the app.",
        },
      },
      required: ["service"],
    },
    async execute(args, ctx) {
      const deeplinks = require("../fulfillment/deeplinks");

      // YouTube isn't a fulfillment provider — it has no order to prepare,
      // so it keeps its own plain search link.
      if (args.service === "youtube") {
        const url = args.query
          ? `https://www.youtube.com/results?search_query=${encodeURIComponent(args.query)}`
          : "https://www.youtube.com/";
        return {
          ok: true,
          deviceAction: { type: "open_url", url },
          speak: args.query ? `Opening YouTube for ${args.query}.` : "Opening YouTube.",
        };
      }

      // Our affiliate tracking on the link when we earn on the store
      // (affiliate/wrap.js); a tracked link opens as https, not intent://.
      const link = await require("../affiliate/wrap").wrapLink(
        (platform) => deeplinks.shop({ provider: args.service, query: args.query, platform }),
        { userId: ctx.userId, platform: ctx.platform });
      if (!link) return { ok: false, error: `I can't open ${args.service}.` };

      return {
        ok: true,
        deviceAction: { type: "open_url", url: link.url },
        speak: deeplinks.speakFor({
          precision: link.precision,
          providerLabel: deeplinks.labelFor(args.service),
          what: args.query,
        }),
      };
    },
  });
};
