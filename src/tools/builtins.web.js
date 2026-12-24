/**
 * BUILT-IN TOOLS: research and reading web pages.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const { safeFetch } = require("../services/safeFetch");
const { extractReadableText, decodeEntities } = require("./pageText");

module.exports = function register() {
  registry.register({
    name: "deep_research",
    // Pointless without a search provider — hide it rather than promise it.
    available: () => Boolean(require("./webSearch").provider()),
    description:
      "Research a question properly: several searches from different angles, " +
      "then a written brief with its sources, saved to the user's documents. " +
      "Use for 'research X', 'find out everything about Y', 'compare A and B' " +
      "— questions where one search result is not an answer. It takes about a " +
      "minute and finishes AFTER this conversation: tell the user it is being " +
      "worked on and that you will let them know, then move on. Never wait " +
      "for it and never describe findings you have not been given.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The research question, in full." },
      },
      required: ["question"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const question = String(args.question || "").trim();
      if (question.length < 8) {
        return { ok: false, error: "that is too short to research — what exactly should I look into?" };
      }
      try {
        await require("../infra/jobs").enqueue(
          "deep_research", { userId: ctx.userId, question }, { userId: ctx.userId }
        );
      } catch (e) {
        return { ok: false, error: `could not start the research: ${String(e.message).slice(0, 120)}` };
      }
      return {
        ok: true,
        data: { question, status: "started" },
        speak: "",
        note:
          "STARTED, not finished. Tell the user you are researching it and " +
          "will put a brief in their documents in a minute or so. Do NOT " +
          "state any findings — you have none yet.",
      };
    },
  });

  registry.register({
    name: "look_at_screenshot",
    requiresPermission: "camera",
    minAppBuild: 26,
    description:
      "Look at a SCREENSHOT or photo already on the user's phone and answer " +
      "about it. Use when they say 'look at this screenshot', 'what does " +
      "this say', 'read this for me', 'what do I do about this' and the " +
      "thing is a picture they already have — an error message, a bill, a " +
      "form, a message thread, a poster. They pick it from their gallery. " +
      "For something in front of them RIGHT NOW use analyze_camera instead. " +
      "You cannot see their live screen; never claim you can.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description:
            "What to find out about it, in the user's own words. Leave empty " +
            "to just read and explain what it shows.",
        },
      },
    },
    async execute(args) {
      return {
        ok: true,
        deviceAction: {
          type: "ask_about_image",
          source: "gallery",
          question: String(args.question || "").slice(0, 400),
        },
        speak: "",
        note:
          "The gallery is opening for them to pick the picture. NOTHING has " +
          "been read yet — the answer arrives as a [SYSTEM] line once they " +
          "choose. Say you are ready to look, then WAIT. Do not describe an " +
          "image you have not been given.",
      };
    },
  });

  registry.register({
    name: "read_webpage",
    description:
      "Read the actual TEXT of a web page so you can summarise it, answer a " +
      "question about it, pull a figure out of it, or translate it. Use this " +
      "whenever the user asks what a page or article SAYS — 'summarise this', " +
      "'what does this article say', 'what's the price on that page'. " +
      "web_search gives you titles and snippets; this gives you the page. " +
      "open_webpage only puts it on their screen and tells you nothing.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full http(s) URL of the page to read." },
      },
      required: ["url"],
    },
    async execute(args) {
      const url = String(args.url || "").trim();
      if (!/^https?:\/\//i.test(url)) {
        return { ok: false, error: "need a full http(s) URL" };
      }
      let html, mime;
      try {
        // safeFetch: the URL is model-chosen, so it must not reach this
        // server's own network (SSRF) — see services/safeFetch.js.
        const r = await safeFetch(url, {
          headers: {
            "user-agent": "MyAssistant/1.0 (+https://myassistantapp.tech)",
            accept: "text/html,application/xhtml+xml",
          },
        }, { timeoutMs: 20000 });
        if (!r.ok) return { ok: false, error: `the site returned ${r.status}` };
        mime = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (mime && !/^text\/(html|plain)$|xhtml/.test(mime)) {
          return {
            ok: false,
            error: `that link is a ${mime} file, not a readable page`,
            data: {
              hint: mime === "application/pdf"
                ? "offer save_web_document to keep the PDF instead"
                : "say plainly that it is not a page you can read",
            },
          };
        }
        // Cap the DOWNLOAD, not just the extract: a 50 MB page must not
        // be pulled into memory to produce 8 kB of text.
        const reader = r.body.getReader();
        const chunks = [];
        let size = 0;
        while (size < 3 * 1024 * 1024) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          size += value.length;
        }
        try { await reader.cancel(); } catch (_) {}
        html = Buffer.concat(chunks.map(Buffer.from)).toString("utf8");
      } catch (e) {
        return { ok: false, error: `could not read it: ${String(e.message).slice(0, 120)}` };
      }

      const text = extractReadableText(html);
      if (text.length < 40) {
        return {
          ok: false,
          error: "that page had almost no readable text",
          data: {
            hint:
              "It is probably rendered by JavaScript or behind a login. Say so " +
              "plainly and offer to open it on their screen instead — do NOT " +
              "summarise it from the title or from memory.",
          },
        };
      }
      const title = (/<title[^>]*>([\s\S]{1,300}?)<\/title>/i.exec(html) || [])[1];
      return {
        ok: true,
        data: {
          url,
          title: decodeEntities(String(title || "").trim()).slice(0, 200),
          text: text.slice(0, 8000),
          truncated: text.length > 8000,
        },
        speak: "",
        note:
          "This is the page's real text. Answer from IT, not from what you " +
          "already believed about the page. If it does not contain the answer, " +
          "say that rather than filling the gap.",
      };
    },
  });
};
