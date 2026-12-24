/**
 * BUILT-IN TOOLS: search, schedule, news and law.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");

module.exports = function register() {
  // ---------------- WEB SEARCH (interface defined, key required) ----------

  registry.register({
    name: "web_search",
    // Hidden when no search provider is configured.
    available: () => Boolean(require("./webSearch").provider()),
    description:
      "Search the live web. USE THIS BY DEFAULT for anything that could " +
      "have changed since training: prices, rates, fares, gold and fuel " +
      "rates, today's news, scores, opening hours, availability, who holds " +
      "a post, what a company just did, and anything about a named local " +
      "business or a real person (their official Instagram handle, their " +
      "clinic, their address). It is cheap and uncapped on this account — " +
      "never skip it to save quota, and never answer such a question from " +
      "memory instead. Weather and currency rates come from their own " +
      "dedicated sources through this same tool, so ask it for those too. " +
      "Then answer from the RESULTS: quote the figures, names and dates " +
      "they contain rather than your own impression of the subject.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Search query" } },
      required: ["query"],
    },
    async execute(args, ctx) {
      const search = require("./webSearch");
      // ctx carries the user's coordinates, so "what's the weather" with no
      // place named answers for where they actually are.
      // A LOCAL question with no place named gets the owner's city: "Lalit
      // Ashok address" is the one in THEIR city, not whichever the web
      // ranks first (a Goa resort, 2026-09-24).
      let q = String(args.query || "");
      const LOCAL = /\b(?:address|near(?:by| me)?|directions?|located|location|hotel|restaurant|hospital|clinic|pharmacy|chemist|shop|store|mall|showroom|branch|office|timings?|opening hours|open now|phone number|contact number|pin ?code)\b/i;
      if (LOCAL.test(q) && Number.isFinite(Number(ctx.lat))) {
        const geo = require("../users/whereNow");
        if (!geo.namesAPlace(q)) {
          const where = await geo.whereNow(ctx.lat, ctx.lng).catch(() => null);
          if (where && (where.city || where.label)) q = `${q} ${where.city || where.label}`;
        }
      }
      return search.run(q, { lat: ctx.lat, lng: ctx.lng });
    },
  });

  /* ---------------------------------------------------------------- */
  /* THE DAY'S COMMITMENTS                                             */
  /*                                                                   */
  /* Not an "appointments" feature. A doctor's clinic list, a lawyer's  */
  /* hearings and anybody's dentist appointment are the same question,  */
  /* and the answer has to come from every place a commitment can be    */
  /* made — calendar, bookings, recalls, reminders — or the count at    */
  /* the top of the panel is simply wrong.                              */
  /* ---------------------------------------------------------------- */

  registry.register({
    name: "show_schedule",
    deviceAction: true,
    description:
      "Show the user's commitments for a day on their screen and say how " +
      "many there are. USE THIS for 'show me today's appointments', " +
      "'what meetings do I have', 'my schedule', 'who am I seeing " +
      "tomorrow', 'my hearings today', 'am I free this afternoon'. It " +
      "covers calendar meetings, bookings, client and patient recalls, and " +
      "time-bound reminders together. Do NOT read the whole list aloud — " +
      "the list is on screen; say the count and the next one or two.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        day: {
          type: "string",
          description:
            "Which day: 'today' (default), 'tomorrow' or 'yesterday'.",
          enum: ["today", "tomorrow", "yesterday"],
        },
      },
    },
    async execute(args, ctx) {
      const uid = Number(ctx.userId);
      if (!Number.isInteger(uid) || uid <= 0) {
        return { ok: false, error: "not signed in" };
      }
      const offsets = { today: 0, tomorrow: 1, yesterday: -1 };
      const dayOffset = offsets[String(args.day || "today").toLowerCase()] ?? 0;
      try {
        const out = await require("../services/schedule").forDay(uid, {
          dayOffset,
          tzOffsetMin: Number.isFinite(ctx.tzOffsetMin) ? ctx.tzOffsetMin : 330,
        });
        const when = out.label || "that day";
        const spoken = out.items.slice(0, 2)
          .map((i) => `${i.time} ${i.title}`)
          .join(", ");
        return {
          ok: true,
          deviceAction: {
            type: "show_schedule",
            day: when,
            total: out.total,
            items: out.items,
            failed: out.failed,
          },
          speak: out.total
            ? `${out.total} ${when}: ${spoken}`
            : `Nothing scheduled ${when}.`,
          note:
            (out.failed.length
              ? `COULD NOT REACH: ${out.failed.join(", ")}. Say the list may ` +
                "be incomplete because one source could not be read — do NOT " +
                "present this as a complete day. "
              : "") +
            "THE LIST IS ON THEIR SCREEN. Say how many there are and the " +
            "next one or two in your own words. Do NOT read every entry, " +
            "do NOT list times like a table, and do NOT ask which one they " +
            "want — they can see it.",
        };
      } catch (e) {
        return {
          ok: false,
          error: `schedule failed: ${String(e.message).slice(0, 160)}`,
          note:
            "Say you could not pull their schedule up just now — NOT that " +
            "they have nothing on. Never invent an appointment.",
        };
      }
    },
  });

  /* ---------------------------------------------------------------- */
  /* NEWS                                                              */
  /*                                                                   */
  /* Ten headlines read aloud takes over a minute and nobody remembers */
  /* the fourth. The list goes ON SCREEN, scrollable, while the voice  */
  /* covers only the top few — and tapping one opens that story for it */
  /* to actually read. The panel is the answer; the narration is the   */
  /* summary of the answer.                                            */
  /* ---------------------------------------------------------------- */

  registry.register({
    name: "show_news",
    deviceAction: true,
    available: () => Boolean(process.env.BRAVE_SEARCH_API_KEY),
    description:
      "Show today's headlines on the user's screen and read out the top " +
      "few. USE THIS whenever they ask for the news, headlines, what is " +
      "happening today, or news about a particular subject — do NOT use " +
      "web_search for that and do NOT read a long list aloud. Pass a topic " +
      "only if they named one ('sports news', 'news about the budget'); " +
      "leave it empty for general headlines. MATCH THE NUMBER THEY ASKED " +
      "FOR: 'five news' is count 5, 'the best news' or 'the top story' is " +
      "count 1 or 2, 'the latest news' or no number is 10. Ten every time " +
      "is wrong when they asked for fewer.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description:
            "Optional subject, only if the user named one. Empty for " +
            "general headlines.",
        },
        count: {
          type: "integer",
          description:
            "HOW MANY they asked for. 'five news' -> 5. 'the best news' " +
            "or 'the top story' -> 1 or 2. 'the latest news' or no number " +
            "-> 10. Never show ten when they asked for fewer.",
        },
        sort: {
          type: "string",
          enum: ["relevance", "recent"],
          description:
            "'recent' ONLY when they ask for the latest or newest. For " +
            "'top', 'best' or 'main' news use 'relevance' — the most " +
            "important story is rarely the one published most recently.",
        },
      },
    },
    async execute(args, ctx = {}) {
      const news = require("./news");
      try {
        // THE USER'S OWN WORDS WIN. A number they said out loud is not a
        // judgement call, so it is read straight from the utterance and
        // overrides whatever the model guessed. Falls back to the model's
        // count, then to ten.
        const said = news.countFromText(
          ctx.intent || (ctx.session && ctx.session.turn && ctx.session.turn.text) || ""
        );
        const asked = Number(args.count);
        const count =
          said ||
          (Number.isFinite(asked) && asked > 0 ? Math.min(asked, 10) : 10);
        const out = await news.headlines({
          topic: String(args.topic || "").trim(),
          count,
          sort: args.sort === "recent" ? "recent" : "relevance",
        });
        if (!out.items.length) {
          return {
            ok: false,
            error: "no_headlines",
            note:
              "Say you could not get the headlines just now — NOT that " +
              "there is no news — and offer to try again.",
          };
        }
        // Only the top three are spoken. The rest are on screen, which is
        // the whole point of the panel.
        const spoken = out.items.slice(0, 3)
          .map((x, i) => `${i + 1}. ${x.title}`)
          .join(" ");
        // The deck on screen is what "read me the second one" counts from.
        news.rememberShown(ctx.userId, out.topic, out.items);
        // Build 111 shows a deck of cards and has read_news_story; older
        // apps still show the list, and must not be told to swipe.
        const deck = Number(ctx.appBuild) >= 111;
        return {
          ok: true,
          deviceAction: { type: "show_news", topic: out.topic, items: out.items },
          speak: spoken,
          note: deck
            ? "THE STORIES ARE NOW ON THEIR SCREEN as a deck of cards they " +
              "can swipe through. Say in ONE short line that the headlines " +
              "are up, then read ONLY the top three headlines — ONE short " +
              "line each, keeping each headline's own key words (the deck " +
              "follows along as you say them) — or ALL of them when they " +
              "asked for just one or two. Do NOT read URLs or source names " +
              "and do NOT ask which one they want. They can say 'read me " +
              "the second one' or 'tell me more about the cricket story': " +
              "for that call read_news_story. Tapping a card opens the full " +
              "story."
            : "THE HEADLINES ARE NOW ON THEIR SCREEN. Say in ONE short line " +
              "that today's headlines are up, then read out ONLY the top two " +
              "or three in your own words — or ALL of them when they asked " +
              "for just one or two. Do NOT list every item, do NOT read " +
              "URLs or source names, and do NOT ask which one they want — " +
              "they can see the list and will tap one. Tapping a headline " +
              "opens the full story for you to read, so there is nothing for " +
              "them to do first.",
        };
      } catch (e) {
        return {
          ok: false,
          error: `news failed: ${String(e.message).slice(0, 160)}`,
          note:
            "Say you could not fetch the headlines at the moment. Never " +
            "invent a headline or recite news from memory as if it were " +
            "today's.",
        };
      }
    },
  });

  // ONE STORY FROM THE DECK, READ PROPERLY (2026-09-25). "Read me the
  // second one" / "tell me more about the cricket story" — picked from
  // the deck this user was just shown (show_news or Hub → News), never
  // from a new search whose order may have moved. The article is read
  // with read_webpage's own guarded fetch, and the card comes forward on
  // the phone while it is summarised.
  registry.register({
    name: "read_news_story",
    // news_focus is new in build 111; an older app would drop it.
    minAppBuild: 111,
    deviceAction: true,
    description:
      "Read ONE story from the news cards on their screen and summarise it " +
      "— 'read me the second one', 'tell me more about the cricket story', " +
      "'what does the third one say'. Pass `which`: the story's number on " +
      "the deck (1 is the first card) or words from its headline. It works " +
      "only from the deck they were just shown; if there is none, use " +
      "show_news first. It brings that card to the front and returns the " +
      "article's text for a SHORT spoken summary.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        which: {
          type: "string",
          description:
            "The story's number on the deck ('2', 'second', 'last') or words " +
            "from its headline ('cricket', 'the budget').",
        },
      },
      required: ["which"],
    },
    async execute(args, ctx = {}) {
      const news = require("./news");
      const deck = news.lastShown(ctx.userId);
      if (!deck || !deck.items.length) {
        return {
          ok: false,
          error: "no_news_on_screen",
          note:
            "There is no news deck from the last half hour to pick from. " +
            "Offer to show today's headlines — do NOT guess a story.",
        };
      }
      const pick = news.pickStory(deck.items, args.which);
      if (!pick) {
        return {
          ok: false,
          error: "no_such_story",
          data: {
            stories: deck.items.slice(0, 12).map((s, i) => `${i + 1}. ${s.title}`),
          },
          note:
            `"${String(args.which || "").slice(0, 60)}" does not match a story ` +
            "on their screen. Ask which one they mean, by number or a word " +
            "from its headline, in one short line.",
        };
      }
      const { index, item } = pick;
      const about = {
        number: index + 1, title: item.title, source: item.source, url: item.url,
      };
      const focus = { type: "news_focus", id: item.id };
      let page = null;
      try {
        page = await registry.get("read_webpage").execute({ url: item.url }, ctx);
      } catch (e) {
        page = { ok: false, error: String(e.message || e) };
      }
      if (page && page.ok && page.data && page.data.text) {
        const text = String(page.data.text);
        return {
          ok: true,
          deviceAction: focus,
          data: { ...about, text: text.slice(0, 6000), truncated: text.length > 6000 || !!page.data.truncated },
          speak: "",
          note:
            `Story ${index + 1} is now at the front of their deck. Give a ` +
            "SHORT spoken summary of THIS article: three or four sentences " +
            "in your own words, from the text above, the main point first. " +
            "Do not read the URL or the web address. If the text does not " +
            "say something, do not fill the gap.",
        };
      }
      // Paywalls and script-built pages cannot be read. The card still
      // comes forward, and its own summary is what there is to say.
      const summary = [item.snippet, ...(item.extra || [])].filter(Boolean).join(" ").slice(0, 1200);
      return {
        ok: true,
        deviceAction: focus,
        data: { ...about, text: "", summary, readable: false },
        speak: "",
        note: summary
          ? "The article itself could not be read, so all you have is its " +
            "summary above. Give its gist in one or two sentences, say that " +
            "is all the summary says, and offer to open the full article. " +
            "Never add details that are not in it."
          : "The article could not be read and there is no summary. Say so " +
            "in one line and offer to open the full article on their screen. " +
            "Never invent what it says.",
      };
    },
  });

  /* ---------------------------------------------------------------- */
  /* INDIAN LAW                                                        */
  /*                                                                   */
  /* One source - Indian Kanoon - split into two tools, because a      */
  /* lawyer asks two questions and each wants a different slice of it. */
  /*                                                                   */
  /*   indian_law       doctypes:laws      Central Acts and Rules      */
  /*   indian_case_law  doctypes:judgments SC, High Courts, districts  */
  /*                                                                   */
  /* "What does section 302 say" must never reach the paid API, and    */
  /* "has the Supreme Court ruled on this" cannot be answered without  */
  /* it. The descriptions below are what makes the model choose right, */
  /* so they name the question type, not the vendor.                   */
  /* ---------------------------------------------------------------- */

  registry.register({
    name: "indian_law",
    // Dark without a token: saying judgments and Acts cannot be looked up
    // is survivable. A model inventing a section or a citation is not.
    available: () => require("./indianKanoon").available(),
    description:
      "Look up INDIAN STATUTE TEXT — Central Acts and Rules — by citation " +
      "or keyword: the Constitution, IPC, BNS, BNSS, BSA, the Negotiable " +
      "Instruments Act (cheque bounce, s.138), Companies Act, Contract " +
      "Act, CPC, CrPC, GST and the rest. USE THIS, NOT web_search, for " +
      "'what does section 302 say', 'article 21', 'section 138 NI Act', " +
      "'the provision on anticipatory bail'. It returns the Act's own " +
      "wording. For JUDGMENTS and precedent use indian_case_law instead.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "The provision as the user referred to it — 'IPC 302', " +
            "'article 21', 'section 138 Negotiable Instruments Act'. " +
            "Do not pre-parse it.",
        },
      },
      required: ["query"],
    },
    timeoutMs: 45_000,
    async execute(args) {
      const ik = require("./indianKanoon");
      const q = String(args.query || "").trim();
      if (!q) return { ok: false, error: "empty query" };
      try {
        // doctypes:laws confines the search to Central Acts and Rules, so
        // "section 302" returns the PROVISION rather than the ten thousand
        // judgments that happen to cite it. statuteQuery then turns what
        // the user actually said into what this index wants — measured on
        // the live API, "can you tell me what section 420 says" returned
        // the Police Regulations, Bengal, 1943 until it did.
        const prepared = ik.statuteQuery(q);
        const out = await ik.research(prepared, { doctypes: "laws", depth: 2 });
        if (!out.docs.length) {
          return {
            ok: false,
            error: "not_found",
            data: {
              hint:
                "The search ran and returned no Act for those terms. Say you " +
                "could not find that provision and ask which Act they mean — " +
                "do NOT quote a section from memory, and do NOT invent one.",
            },
          };
        }
        return {
          ok: true,
          provider: "indiankanoon",
          data: out,
          speak: out.docs
            .slice(0, 3)
            .map((d) => {
              const body = (d.passages && d.passages.length
                ? d.passages.join(" … ")
                : d.snippet || ""
              ).slice(0, 600);
              return `${d.title}\n   ${body}`;
            })
            .join("\n"),
          note:
            "Quote the provision and name the Act and section — that is " +
            "what a lawyer needs. Never paraphrase wording the passages do " +
            "not contain, and never invent a section number. Do NOT add a " +
            "disclaimer about this not being legal advice; they know.",
        };
      } catch (e) {
        const m = String(e.message || "");
        return {
          ok: false,
          error: `law lookup failed: ${m.slice(0, 160)}`,
          note:
            /balance|rate limit|auth|not_configured/i.test(m)
              ? "The legal database is unavailable right now (credit or " +
                "credentials). Say you could not look the provision up at " +
                "the moment — NOT that it does not exist — and offer to retry."
              : "SAY YOU COULD NOT LOOK IT UP, not that the law does not " +
                "exist. Never quote a section from memory to fill the gap.",
        };
      }
    },
  });

  registry.register({
    name: "indian_case_law",
    // Dark without a token: better to say judgments cannot be searched
    // than to let the model invent one, which is the worst thing a legal
    // assistant can do.
    available: () => require("./indianKanoon").available(),
    description:
      "Search INDIAN JUDGMENTS AND CASE LAW — Supreme Court, High Courts " +
      "and tribunals — on Indian Kanoon. Use for 'is there a judgment " +
      "on...', 'what has the Supreme Court said about...', 'find me case " +
      "law on...', 'precedent for...', or when the user names a case. " +
      "Returns the court, the date and the passage of each judgment that " +
      "matches. For the WORDING OF A STATUTE use indian_law instead — it " +
      "is free and exact; this is billed per search.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "What to search for, in legal terms — 'anticipatory bail " +
            "498A', 'cheque dishonour section 138 limitation'.",
        },
      },
      required: ["query"],
    },
    timeoutMs: 45_000,
    async execute(args) {
      const ik = require("./indianKanoon");
      const q = String(args.query || "").trim();
      if (!q) return { ok: false, error: "empty query" };
      try {
        // Filler stripped, but NOT pinned to the title: a judgment is
        // titled by its parties, so title: would exclude every case that
        // discusses the point without naming it.
        const out = await ik.research(ik.stripFiller(q), { doctypes: "judgments" });
        if (!out.docs.length) {
          return {
            ok: false,
            error: "no_judgments_found",
            data: {
              hint:
                "The search ran and genuinely returned nothing. Say no " +
                "reported judgment came up for those terms and offer to try " +
                "different wording — do NOT invent a case, a citation or a " +
                "judge's name.",
            },
          };
        }
        return {
          ok: true,
          provider: "indiankanoon",
          data: out,
          speak: out.docs
            .slice(0, 4)
            .map((d) => {
              const head =
                `${d.title}${d.court ? ` (${d.court}` : ""}` +
                `${d.date ? `, ${String(d.date).slice(0, 10)}` : ""}${d.court ? ")" : ""}`;
              const body = (d.passages && d.passages.length
                ? d.passages.join(" … ")
                : d.snippet || ""
              ).slice(0, 500);
              return `${head}\n   ${body}`;
            })
            .join("\n"),
          note:
            "These are REAL judgments. Name the case and the court when you " +
            "answer, and never state a holding the passages do not support. " +
            "If the passages are thin, say what was found and offer to open " +
            "the judgment rather than filling the gap from memory. Do not " +
            "add a legal-advice disclaimer.",
        };
      } catch (e) {
        const m = String(e.message || "");
        return {
          ok: false,
          error: `case law search failed: ${m.slice(0, 160)}`,
          note:
            /balance|rate limit|auth/i.test(m)
              ? "The case-law service is unavailable right now (credit or " +
                "credentials). Say you could not search the judgments at the " +
                "moment — NOT that no such case exists — and offer to retry."
              : "Say you could not search case law just now. Never invent a " +
                "judgment or a citation to fill the gap.",
        };
      }
    },
  });
};
