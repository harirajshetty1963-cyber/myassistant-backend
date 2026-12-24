/**
 * BUILT-IN TOOLS: writing, documents, pictures and video.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");
const { safeFetch } = require("../services/safeFetch");

module.exports = function register() {
  // PUBLIC PDFs (2026-10-07). "Arnesh vs State of Bihar pdf" went to
  // find_document, searched only the user's own files and ended at "I
  // don't find that in your documents". A public document is found on the
  // web: the real PDF is opened when one turns up (official sources
  // first), otherwise the Google results page — never a dead end.
  registry.register({
    name: "open_public_pdf",
    description:
      "Find and OPEN a PUBLIC document or PDF from the internet on the " +
      "user's phone — a court judgment ('Arnesh Kumar vs State of Bihar " +
      "pdf'), an Act or rules, a government form, circular or notification, " +
      "a syllabus, a research paper, a product manual. Opens the actual " +
      "PDF when one is found (official .gov.in / .nic.in / court sites " +
      "preferred), otherwise the search results page. NOT for the user's " +
      "own saved documents (find_document).",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "The document, in full ('Arnesh Kumar vs State of Bihar 2014 " +
            "Supreme Court judgment') — expand short case names.",
        },
      },
      required: ["query"],
    },
    timeoutMs: 25_000,
    async execute(args, ctx) {
      const q = String(args.query || "").replace(/\b(pdf|download|open|show me)\b/gi, " ")
        .replace(/\s+/g, " ").trim().slice(0, 200);
      if (!q) return { ok: false, error: "empty query" };
      const google = {
        ok: true,
        deviceAction: {
          type: "open_url",
          url: `https://www.google.com/search?q=${encodeURIComponent(q + " pdf")}`,
        },
        speak: `I couldn't pin down the exact PDF, so I've opened the search results for ${q.slice(0, 60)} — the PDF links are at the top.`,
      };
      let results = [];
      const ws = require("./webSearch");
      try {
        const r = await ws.run(`${q} filetype:pdf`, ctx || {});
        if (r && r.ok && Array.isArray(r.data)) results = r.data;
      } catch (_) {}
      const words = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["the", "and", "state", "versus"].includes(w));
      const OFFICIAL = /(\.gov\.in|\.nic\.in|sci\.gov\.in|indiacode|egazette|judis|ecourts|indiankanoon\.org|\.ac\.in|\.edu)$/i;
      const scored = [];
      for (const x of results) {
        let u;
        try { u = new URL(String(x.url || "")); } catch (_) { continue; }
        if (!/^https?:$/.test(u.protocol)) continue;
        const isPdf = /\.pdf$/i.test(u.pathname) || /\bpdf\b/i.test(String(x.title || ""));
        const text = `${x.title || ""} ${x.snippet || ""} ${u.pathname}`.toLowerCase();
        const hits = words.filter((w) => text.includes(w)).length;
        const score = (isPdf ? 4 : 0) + (OFFICIAL.test(u.hostname) ? 3 : 0) + hits * 2;
        if (isPdf && hits >= Math.min(2, words.length)) scored.push({ u, x, score });
      }
      scored.sort((a, b) => b.score - a.score);
      // Drop a link only when it CLEARLY is not the file (404 or a web
      // page). A check that merely fails proves nothing: government sites
      // often have expired certificates or resolve badly from a server
      // while opening fine in the phone's browser.
      for (const c of scored.slice(0, 3)) {
        try {
          // safeFetch (2026-11-25): a search result's link is outside
          // content and must not reach this server's own network.
          const head = await safeFetch(c.u.href, { method: "HEAD" }, { timeoutMs: 4000 });
          const type = String(head.headers.get("content-type") || "");
          if (head.status === 404 || head.status === 410) continue;
          if (head.ok && /text\/html/i.test(type)) continue;
        } catch (_) { /* unverifiable from here — still a good match */ }
        const source = c.u.hostname.replace(/^www\./, "");
        return {
          ok: true,
          data: { url: c.u.href, title: c.x.title || "", source },
          deviceAction: { type: "open_url", url: c.u.href },
          speak: `Opening the PDF of ${q.slice(0, 80)} from ${source}.`,
        };
      }
      return google;
    },
  });

  registry.register({
    name: "present_text",
    description:
      "Put a WRITTEN piece on the user's screen to READ — a speech, meeting script, " +
      "talking points, plan, list, or a decision breakdown. Emails, letters and " +
      "anything they will edit or send go to draft_text instead. " +
      "YOU write the full content; the phone shows it in a reader the user " +
      "can scroll, copy and share. Use whenever the user asks you to " +
      "write/draft/generate/prepare something meant to be READ or REUSED " +
      "('generate a script for my speech today', 'draft a reply', 'help me " +
      "decide — lay it out'). Plain text only: short paragraphs, blank " +
      "lines between sections, CAPITALISED or numbered headings — no " +
      "markdown symbols like ** or #.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short title ('Speech — Team Meeting').",
        },
        content: {
          type: "string",
          description: "The complete written piece, ready to read out or send.",
        },
      },
      required: ["title", "content"],
    },
    async execute(args) {
      const title = String(args.title || "").trim().slice(0, 120);
      const content = String(args.content || "").trim().slice(0, 20000);
      if (!content) return { ok: false, error: "nothing to show" };
      return {
        ok: true,
        deviceAction: { type: "show_text", title, content },
        speak: "It's on your screen — tell me if you want any part changed.",
      };
    },
  });

  // ---------------- DRAFT PAD (2026-10-04) ----------------
  //
  // The phone writes the text itself, streamed from POST /ai/draft, so the
  // words appear as they are written and an edit works on what is on the
  // pad right now (the user may have typed in it). These tools only open
  // the pad and pass the instruction along.
  registry.register({
    name: "draft_text",
    description:
      "Open the editable draft pad and write something the user will edit, save or send: an " +
      "email, letter, cover letter, message, application, post, essay, script, notice. Put " +
      "EVERYTHING they said about it (recipient, purpose, points, tone, language, length) in " +
      "`instruction`; the pad writes it live on screen. Do not write the text yourself.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title ('Leave letter to manager')." },
        instruction: { type: "string", description: "What to write, with every detail the user gave." },
      },
      required: ["title", "instruction"],
    },
    async execute(args) {
      const title = String(args.title || "").trim().slice(0, 120) || "Draft";
      const instruction = String(args.instruction || "").trim().slice(0, 4000);
      if (!instruction) return { ok: false, error: "what should I write?" };
      return {
        ok: true,
        deviceAction: { type: "open_draft", title, instruction },
        speak: "Writing it on your screen now — tell me anything to change.",
      };
    },
  });

  registry.register({
    name: "edit_draft",
    description:
      "Change the text in the draft pad (a draft being written, or text they pasted to edit): " +
      "'change the second paragraph', 'make it more formal', 'add a line about Monday', 'keep " +
      "going', 'translate it to Kannada'. Put their exact request in `instruction`; only that " +
      "part changes.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        instruction: { type: "string", description: "The change, in their words, with every detail." },
      },
      required: ["instruction"],
    },
    async execute(args) {
      const instruction = String(args.instruction || "").trim().slice(0, 4000);
      if (!instruction) return { ok: false, error: "what should I change?" };
      return {
        ok: true,
        deviceAction: { type: "edit_draft", instruction },
        speak: "Changing it now.",
      };
    },
  });

  // ---------------- DOCUMENT STUDIO ----------------
  //
  // present_text puts words on the SCREEN. This makes a FILE — the thing
  // you attach to an email, print, or open in PowerPoint. It is the one
  // job people still went to a laptop (and to ChatGPT) for.
  registry.register({
    name: "create_document",
    description:
      "MAKE A REAL FILE and save it to the user's documents — a PDF, a " +
      "PowerPoint deck, a Word document or an Excel sheet. This is the " +
      "tool for 'make me a PPT on solar energy', 'prepare a two-page " +
      "report on this', 'create an invoice for Mehta', 'draft a proposal " +
      "as a PDF', 'build me a budget spreadsheet', 'make my resume', " +
      "'turn these notes into a presentation', 'give me a leave letter I " +
      "can print'.\n" +
      "PICK THE KIND FROM WHAT THEY WILL DO WITH IT: slides for anything " +
      "presented or shown to a room; sheet for numbers, budgets, " +
      "trackers, lists that get sorted or summed; doc when they said Word " +
      "or will edit it themselves; pdf for everything else that is read, " +
      "printed, signed or emailed as-is.\n" +
      "YOU DO NOT WRITE THE CONTENT HERE. Pass a one-line `topic` and, in " +
      "`brief`, anything the user specified — length, sections, the ask, " +
      "the occasion, the numbers to hit. A dedicated writer expands it " +
      "into the finished document, so a rich brief is worth more than a " +
      "long topic. If the user or an earlier step already supplied the " +
      "material (figures, notes, an email, a transcript, search results), " +
      "put it in `source_text` VERBATIM — it is then used as the source " +
      "of truth instead of being invented.\n" +
      "ACT, DO NOT ASK. Choose the kind, the length and the structure " +
      "yourself and build it. No question about format, no confirming the " +
      "outline first, no narrating what you are about to do — one short " +
      "sentence after it exists is the whole reply. It takes several " +
      "seconds; that is normal.\n" +
      "BUILD ON WHAT ALREADY EXISTS. 'Make a deck out of that report' or " +
      "'turn my notes into a PDF' means find_document or get_last_document " +
      "FIRST, then pass what it returns as `source_text`. A topic that " +
      "needs current facts — this year's numbers, a live price, recent " +
      "news — means web_search first and the findings in `source_text`, " +
      "so the document is researched rather than remembered.\n" +
      "NOT FOR SOMETHING THAT ALREADY EXISTS IN THE WORLD — a metro map, " +
      "a government form, a real company's report, a court judgment. Those " +
      "are web_search plus save_web_document; this tool would write a " +
      "plausible imitation. And not for a quick answer or a short note the " +
      "user only wants to read on their screen — that is present_text.",
    risk: "low",
    // Writing + rendering a document measures 3-8s; a 30-slide deck or a
    // long report can run past the 30s default, and a document that
    // arrives late still beats one the user has to ask for twice.
    timeoutMs: 120_000,
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["pdf", "slides", "doc", "sheet"],
          description:
            "pdf = report/letter/invoice to read or print; slides = .pptx " +
            "presentation; doc = .docx the user will edit; sheet = .xlsx " +
            "for numbers and lists.",
        },
        topic: {
          type: "string",
          description:
            "One line saying what the document IS ('Q3 sales review for " +
            "the board', 'leave letter to my manager for 12-14 October').",
        },
        brief: {
          type: "string",
          description:
            "Everything the user specified: length, sections, tone, the " +
            "point it must land, constraints, names, dates, amounts.",
        },
        source_text: {
          type: "string",
          description:
            "Material already supplied — notes, figures, an email, search " +
            "findings. Used as the source of truth. Paste it verbatim.",
        },
        title: {
          type: "string",
          description: "File name. Defaults to a title the writer chooses.",
        },
        slide_count: {
          type: "integer",
          description: "Slides for kind=slides (default 10, max 30).",
        },
        language: {
          type: "string",
          description:
            "Language to write in. Default English. Use the language the " +
            "user asked for the DOCUMENT in, which is not always the one " +
            "they are speaking.",
        },
        tone: { type: "string", description: "e.g. formal, warm, persuasive, plain." },
        audience: { type: "string", description: "Who reads it — board, client, teacher, bank." },
        client_name: {
          type: "string",
          description: "File it under this client/patient instead of My Documents.",
        },
      },
      required: ["kind", "topic"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const docgen = require("../services/docgen");
      const kind = String(args.kind || "").trim().toLowerCase();
      if (!docgen.KINDS.includes(kind)) {
        return { ok: false, error: `kind must be one of ${docgen.KINDS.join(", ")}` };
      }
      const topic = String(args.topic || "").trim();
      if (!topic) return { ok: false, error: "say what the document should be about" };

      let made;
      try {
        made = await docgen.create(kind, {
          topic,
          brief: String(args.brief || "").slice(0, 4000),
          content: String(args.source_text || "").slice(0, 12000),
          title: String(args.title || "").slice(0, 140),
          count: args.slide_count,
          language: String(args.language || "").slice(0, 40),
          tone: String(args.tone || "").slice(0, 120),
          audience: String(args.audience || "").slice(0, 120),
          tzOffsetMin: ctx.tzOffsetMin,
        });
      } catch (e) {
        return {
          ok: false,
          error: `couldn't build that ${docgen.LABEL[kind]}: ${String(e.message).slice(0, 160)}`,
        };
      }

      const docsStore = require("../docs/store");
      const people = require("../clients/store");
      let row;
      try {
        row = await docsStore.createDocument(ctx.userId, {
          buffer: made.buffer,
          filename: made.filename,
          mime: made.mime,
          note: made.title,
        });
        // The file the assistant just wrote is searchable and answerable
        // like any uploaded one — no second AI pass needed, we already
        // know exactly what is in it.
        await docsStore.setMetadata(ctx.userId, row.id, {
          title: made.title,
          // Never the category guessed from the title: that guess reads a
          // user's save-note, and a "Q3 Sales Report" or a "Test plan"
          // matched /report|test/ and was filed as MEDICAL — then came up
          // for "my last hospital report".
          category: "other",
          docDate: "",
          summary: `${made.label} created by MYASSISTANT — ${made.summary}.`,
          tags: "",
          fullText: made.text,
        });
      } catch (e) {
        return { ok: false, error: `couldn't save it: ${String(e.message).slice(0, 140)}` };
      }
      // Chunked for content search like an upload (routes/docs.js), so
      // "the proposal that mentions the subsidy" finds it by its body.
      // Queued: a long report must not hold up the reply.
      if (made.text) {
        await require("../infra/jobs")
          .enqueue("document.index", { userId: ctx.userId, documentId: row.id, text: made.text },
            { userId: ctx.userId })
          .catch((e) => console.error("create_document index enqueue failed (document kept):", e.message));
      }

      let filedUnder = null;
      if (args.client_name) {
        const rc = await people.resolveByName(ctx.userId, args.client_name);
        if (rc.client && (await people.linkDocument(ctx.userId, row.id, rc.client.id))) {
          filedUnder = rc.client.name;
        }
      }

      const saved = (await docsStore.getDocument(ctx.userId, row.id)) || row;
      return {
        ok: true,
        data: { document: docsStore.toClient(saved), kind, filedUnder, summary: made.summary },
        // Same contract as a download: the LIST opens, not the file. A
        // deck thrown full-screen over a live voice conversation buries
        // the conversation behind it.
        deviceAction: { type: "open_app_screen", screen: "documents" },
        speak: filedUnder
          ? `Your ${made.label} is in ${filedUnder}'s file — ${made.summary}.`
          : `Your ${made.label} is ready in your documents — ${made.summary}.`,
      };
    },
  });

  // GOOGLE, DIRECTLY (owner, 2026-10-04): "show me pictures of X" and
  // "show me the search results for X" open Google Images / Google Search
  // on the phone with the query filled in — the real results, nothing
  // downloaded or guessed. (show_pictures used to fetch photos into the app.)
  const googleUrl = (q, images) =>
    `https://www.google.com/search?${images ? "udm=2&" : ""}q=${encodeURIComponent(q)}`;

  registry.register({
    name: "show_pictures",
    description:
      "SHOW PICTURES of anything — 'show me a picture of Virat Kohli', 'show " +
      "me the Taj Mahal', 'how does a golden retriever look', 'images of " +
      "Rashmika'. Opens GOOGLE IMAGES on the phone with the search filled in. " +
      "This is THE tool for any picture/image/photo request; never open " +
      "Instagram or another app for one unless the user named it. For a " +
      "picture that does not exist yet ('draw me…', 'make a poster') use " +
      "generate_image.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        subject: {
          type: "string",
          description:
            "Who or what to show, as a short search phrase: 'Virat Kohli', " +
            "'Taj Mahal at sunset', 'golden retriever puppy'.",
        },
      },
      required: ["subject"],
    },
    async execute(args) {
      const subject = String(args.subject || "").trim().slice(0, 200);
      if (!subject) return { ok: false, error: "say who or what to show" };
      return {
        ok: true,
        deviceAction: { type: "open_url", url: googleUrl(subject, true) },
        speak: `Opening Google Images for ${subject}.`,
      };
    },
  });

  registry.register({
    name: "show_search_results",
    description:
      "SHOW SEARCH RESULTS on screen — 'show me the search results for X', " +
      "'google X', 'search X on Google', 'open the results for X', 'show me " +
      "websites about X'. Opens GOOGLE SEARCH on the phone with the query " +
      "filled in. Use this when the user wants to SEE results; to ANSWER a " +
      "question yourself use web_search instead.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "What to search for, as the user said it." } },
      required: ["query"],
    },
    async execute(args) {
      const query = String(args.query || "").trim().slice(0, 300);
      if (!query) return { ok: false, error: "say what to search for" };
      return {
        ok: true,
        deviceAction: { type: "open_url", url: googleUrl(query, false) },
        speak: `Opening Google for ${query}.`,
      };
    },
  });

  registry.register({
    name: "generate_image",
    description:
      "CREATE an image from a description — 'draw a poster for my café', " +
      "'make a picture of a beach house at sunset', 'design a birthday " +
      "card for amma', 'generate a logo'. Write a vivid, detailed prompt " +
      "from what the user asked (style, colors, mood, composition) — and " +
      "say the CRAFT out loud in the prompt: the lens or medium, the " +
      "lighting, the palette, what is in focus. A thin prompt gets a thin " +
      "picture; the quality of the result is mostly the quality of these " +
      "words.\n" +
      "SPELL OUT WHAT THE SUBJECT LOOKS LIKE when it has a canonical " +
      "appearance the image model may not know — a deity, a saint, a " +
      "regional dress, a specific temple, a cultural object. Asked for Lord " +
      "Krishna with only 'divine aura, cinematic lighting', the model " +
      "produced a red-skinned idol with the flute through his cheek. State " +
      "the skin colour, the dress, what is held and how it is held. It " +
      "cannot infer any of this, and there is no negative prompt to undo it " +
      "with. Pick `aspect` from what it is for. The image appears on their " +
      "screen and is saved to their documents. Takes a few seconds — never " +
      "refuse a creative request.\n" +
      "NEVER USE THIS FOR SOMETHING THAT REALLY EXISTS AND HAS TO BE " +
      "CORRECT. A metro or route map, a timetable, a fare chart, a form, " +
      "a floor plan, a real company's logo, a diagram of a real system, a " +
      "real place or person or document — this tool would INVENT it. Asked " +
      "to 'download the Bangalore metro map' it once produced a picture of " +
      "a metro map with made-up lines and stations, which is worse than no " +
      "answer because it looks real. For anything of that kind: web_search " +
      "for it, then save_web_document with the image or PDF URL from the " +
      "results (that is what 'download' means), or open_webpage so they can " +
      "see the official one. Generation is for pictures that did not exist " +
      "until they asked for them.\n" +
      // Posters with words (2026-10-02): gpt-image-1 sets words correctly,
      // so a poster is generated outright; the studio only on request.
      "A POSTER, FLYER, BANNER OR CARD WITH WORDS IS MADE HERE: put the " +
      "exact words to print in double quotes in the prompt and say where " +
      "they sit and how large ('a bold headline \"Grand Diwali Sale\" across " +
      "the top, \"Saturday 7 PM, MG Road\" smaller below'). Only the facts " +
      "the user gave go on it. If the ONE fact a poster cannot do without " +
      "is missing — what it is for, or an event's date — ask ONE short " +
      "question first instead of inventing it; otherwise make it now and " +
      "offer changes after. Birthday and greeting cards too: their name " +
      "and wishes in quotes, and no real person's face unless they ask.",
    risk: "low",
    deviceAction: true,
    // The image chain's own budget is 75 s (imagegen.js); the default 30 s
    // cut a slow provider off and lost the show_image for a saved picture.
    timeoutMs: 85_000,
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "Rich visual description of the image to create — subject, " +
            "style, lighting, mood. Expand the user's words into a real " +
            "art prompt.",
        },
        title: {
          type: "string",
          description: "Short human title ('Café poster') for the saved file.",
        },
        aspect: {
          type: "string",
          enum: ["square", "portrait", "landscape", "wide"],
          description:
            "The SHAPE the subject wants, and it matters — a poster, a " +
            "greeting card or a phone wallpaper is portrait; a banner, a " +
            "scene or a desktop wallpaper is landscape; a logo or a feed " +
            "post is square; wide is 16:9. Choose it from what they asked " +
            "for rather than defaulting: everything used to come out square " +
            "and posters were cropped into a box.",
        },
      },
      required: ["prompt"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const prompt = String(args.prompt || "").trim().slice(0, 1400);
      if (!prompt) return { ok: false, error: "describe what to draw" };
      // Pictures need credits once the wallet is enforced (owner, 2026-12-21).
      const may = await require("../billing/service").allowed(ctx.userId, "image").catch(() => ({ ok: true }));
      if (!may.ok) return { ok: false, error: may.message };
      try {
        const { generateImage } = require("../services/imagegen");
        // enhance: a short prompt-writer pass (skipped when the prompt is
        // already rich or the text model is unavailable); aiUpscale: fal
        // esrgan when the provider came back far too small.
        // Quoted words are the poster's text: the enhancer must not
        // rewrite them, so a prompt that carries any is used as written.
        const img = await generateImage(prompt, { aspect: args.aspect, enhance: !args._raw && !/"[^"]{2,}"/.test(prompt), aiUpscale: true });
        const docs = require("../docs/store");
        const ext = img.mime === "image/png" ? "png" : "jpg";
        const row = await docs.createDocument(ctx.userId, {
          buffer: img.buffer,
          filename: `hari-art-${Date.now()}.${ext}`,
          mime: img.mime,
          note: prompt,
        });
        const title = String(args.title || "").trim().slice(0, 120) ||
          `AI image — ${prompt.slice(0, 100)}`;
        // fullText = prompt keeps the docs self-heal pass from spending a
        // vision call re-analyzing an image we already know everything about.
        const updated = await docs
          .setMetadata(ctx.userId, row.id, {
            title,
            category: "other",
            docDate: new Date().toISOString().slice(0, 10),
            summary: `AI-generated image from: ${prompt}`,
            tags: ["generated", "ai-art"],
            fullText: `AI-generated image. Prompt: ${prompt}`,
          })
          .catch(() => null);
        return {
          ok: true,
          // FINISHED, AND SAID SO. Without a data field the live path
          // summarised this to the model as "Device action requested",
          // which is how a generated image came to be described as still
          // on its way — and then, a turn later, as having failed.
          data: {
            generated: true,
            title,
            documentId: row.id,
            note:
              "The image EXISTS. It is on the user's screen now and saved " +
              "in their Documents (Hub → My documents). Tell them both, in " +
              "one short sentence: where it is matters, they look for it " +
              "later. Do not say it is still being made or that it failed.",
          },
          deviceAction: {
            type: "show_image",
            doc_id: row.id,
            prompt,
            title,
            // Full client shape so the app can render + share with no
            // extra round-trip.
            document: docs.toClient(updated || row),
          },
          speak: "Here it is — it's on your screen, and saved in your Documents.",
        };
      } catch (e) {
        console.error("generate_image:", e.message);
        return {
          ok: false,
          error:
            "Image generation hit a snag just now — ask me to try again in a moment.",
        };
      }
    },
  });

  registry.register({
    name: "generate_video",
    description:
      "CREATE a short video clip from a description — 'make a video of " +
      "waves at sunset', 'a clip of my café for Instagram'. It is made in " +
      "the background and takes a couple of minutes: say you are on it and " +
      "that you will tell them when it lands in their documents, then carry " +
      "on. Never wait for it and never describe what you have not seen. " +
      "Write a vivid prompt the way you would for an image.\n" +
      "Tell the user what they are getting: a cinematic sequence of " +
      "generated frames crossfaded with a slow camera push — a real moving " +
      "clip, but not synthesised motion. Describe it as that honestly if " +
      "asked; never call it something it is not.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Rich visual description of the video to create.",
        },
        aspect: {
          type: "string",
          enum: ["wide", "portrait", "square"],
          description:
            "wide (16:9) for a normal clip, portrait for a Reel or Story, " +
            "square for a feed post. Default wide.",
        },
        seconds: {
          type: "integer",
          description: "Roughly how long, 5-15. Default 8.",
        },
      },
      required: ["prompt"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const prompt = String(args.prompt || "").trim().slice(0, 1400);
      if (!prompt) return { ok: false, error: "describe the video" };
      const may = await require("../billing/service").allowed(ctx.userId, "image").catch(() => ({ ok: true }));
      if (!may.ok) return { ok: false, error: may.message };
      try {
        await require("../infra/jobs").enqueue(
          "generate_video",
          {
            userId: ctx.userId,
            prompt,
            aspect: args.aspect || "wide",
            seconds: Math.min(Math.max(Number(args.seconds) || 8, 5), 15),
          },
          { userId: ctx.userId }
        );
      } catch (e) {
        return {
          ok: false,
          error: `could not start the video: ${String(e.message).slice(0, 120)}`,
        };
      }
      return {
        ok: true,
        data: { prompt, status: "started" },
        speak: "",
        note:
          "STARTED, not finished — this takes a couple of minutes and lands " +
          "AFTER this conversation. Tell the user you are making it and that " +
          "you will let them know when it is in their documents, then move " +
          "on. Do NOT describe the video: you have not seen it.",
      };
    },
  });

  /* ------------------------------------------------------------------ */
  /* STYLE STUDIO — "show me how I'd look ..."                           */
  /*                                                                     */
  /* One tool for every recipe rather than ten near-identical ones: the  */
  /* model picks a recipe id and fills its parameters, which is the same  */
  /* decision it would make choosing between ten tools, with ten times   */
  /* less schema in front of it.                                         */
  /* ------------------------------------------------------------------ */
  registry.register({
    name: "try_a_look",
    description:
      "SHOW THE USER HOW THEY WOULD LOOK — on their own photo. 'how would " +
      "I look in a navy suit', 'show me with short hair', 'what about a " +
      "beard', 'make me a LinkedIn photo', 'I need a passport photo', " +
      "'put me in front of an office background', 'dress me for my " +
      "cousin's wedding'.\n" +
      // 2026-09-26: "restore this old photo of my father" used to land
      // here and edit the user's OWN saved selfie — never the old photo.
      "It can only edit the user's own saved Style Studio photo, never an " +
      "old photo or anyone else's.\n" +
      "It uses the photo they saved in Style Studio, edits it, and the " +
      "result appears full-screen on their phone and is saved to their " +
      "files. Takes ten to sixty seconds — say you're on it, then let the " +
      "result speak. Never describe what the picture looks like: you have " +
      "not seen it. Say it is on their screen.\n" +
      "PICK THE RECIPE from what they asked for:\n" +
      "  outfit    clothes — a suit, a saree, a kurta, a jacket\n" +
      "  hair      a haircut or hair colour\n" +
      "  beard     facial hair, or clean-shaven\n" +
      "  eyewear   spectacles or sunglasses\n" +
      "  jewellery a necklace, earrings, bangles\n" +
      "  headshot  a professional / LinkedIn / corporate portrait\n" +
      "  idphoto   a passport, visa, PAN or Aadhaar photograph\n" +
      "  restore   repairing an old, damaged or faded photograph\n" +
      "  backdrop  changing only the background\n" +
      "  occasion  a complete look for a named event\n" +
      "WRITE THE PARAMETERS PROPERLY — the quality of the picture is mostly " +
      "the quality of these words. 'a navy suit' is thin; 'a sharply " +
      "tailored navy-blue two-piece suit with a white shirt and a dark " +
      "silk tie' is what they asked for. Name the fabric, the cut and the " +
      "colour. For Indian clothing name the type exactly — Kanjivaram silk " +
      "saree, ivory sherwani with gold zardozi, cotton chikankari kurta.\n" +
      "If it says they have no photo saved yet, tell them to add one in " +
      "Style Studio — once — and that every look afterwards uses it.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        recipe: {
          type: "string",
          enum: ["outfit", "hair", "beard", "eyewear", "jewellery",
                 "headshot", "idphoto", "restore", "backdrop", "occasion"],
          description: "Which kind of look to make.",
        },
        outfit: {
          type: "string",
          description:
            "recipe=outfit: the garment, described richly — fabric, cut, " +
            "colour, detailing. Also used for the `occasion` recipe's dress " +
            "direction if given.",
        },
        style: {
          type: "string",
          description:
            "recipe=hair: the haircut ('a chin-length blunt bob with a side " +
            "parting'). recipe=beard: the facial hair ('a neat French beard').",
        },
        colour: {
          type: "string",
          description:
            "recipe=hair: the hair colour, or omit to keep their own — " +
            "'Natural black', 'Dark brown', 'Burgundy', 'Salt and pepper', " +
            "'Caramel highlights', 'Silver'.",
        },
        frame: { type: "string", description: "recipe=eyewear: the frames." },
        piece: { type: "string", description: "recipe=jewellery: the piece." },
        attire: {
          type: "string",
          description:
            "recipe=headshot: 'Business suit', 'Formal shirt', 'Smart " +
            "casual', 'Kurta', 'Saree', \"Doctor's coat\", or \"Keep what " +
            "I'm wearing\". recipe=idphoto: clothing for the document photo.",
        },
        backdrop: {
          type: "string",
          description:
            "recipe=headshot: 'Studio grey', 'Modern office', 'Library', " +
            "'Garden light', 'City at night', 'Pure white'.",
        },
        scene: {
          type: "string",
          description: "recipe=backdrop: the new background, described.",
        },
        spec: {
          type: "string",
          enum: ["India passport", "PAN / Aadhaar", "US visa / DV",
                 "Schengen visa", "UK passport"],
          description:
            "recipe=idphoto: WHICH document. Required — each has a different " +
            "size, background colour and head-height rule, and a photo made " +
            "to the wrong one is rejected at the counter. Ask if unclear.",
        },
        occasion: {
          type: "string",
          description:
            "recipe=occasion: the event, in their words ('my cousin's " +
            "wedding reception', 'a job interview'). Also usable with " +
            "recipe=outfit to steer footwear and accessories.",
        },
        notes: { type: "string", description: "Anything else they said that matters." },
        colourise: {
          type: "string",
          enum: ["Add natural colour", "Keep it black and white"],
          description: "recipe=restore only.",
        },
      },
      required: ["recipe"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const recipe = String(args.recipe || "").trim();
      const params = {};
      for (const k of ["outfit", "style", "colour", "frame", "piece", "attire",
                       "backdrop", "scene", "spec", "occasion", "notes",
                       "colourise", "fit", "length"]) {
        const v = String(args[k] || "").trim();
        if (v) params[k] = v;
      }
      // An old photo is never restored by editing the user's own selfie
      // (2026-09-26); the photo-card restore went with the cards (2026-10-02).
      if (recipe === "restore") {
        return { ok: false, error: "restore_unavailable", note: "Restoring an old photo is not available. Nothing was made." };
      }
      // The occasion recipe reads `occasion`; an outfit description handed
      // to it belongs in its notes rather than being dropped.
      if (recipe === "occasion" && params.outfit) {
        params.notes = [params.notes, `dress direction: ${params.outfit}`]
          .filter(Boolean).join("; ");
        delete params.outfit;
      }

      try {
        const out = await require("../studio/run").runRecipe(ctx.userId, {
          recipeId: recipe, params, surface: "voice",
        });
        return {
          ok: true,
          // A data field, so the live path summarises this as FINISHED. An
          // empty one is what made a generated image get announced as
          // still on its way and then, a turn later, as having failed.
          data: {
            generated: true,
            recipe,
            documentId: out.document.id,
            size: `${out.width}x${out.height}`,
            note:
              "The picture EXISTS, is on the user's screen now and is saved " +
              "to their files. Do not say it is still being made, do not " +
              "say it failed, and do not describe what is in it.",
          },
          deviceAction: {
            type: "show_image",
            doc_id: out.document.id,
            title: out.document.title,
            document: out.document,
          },
          speak:
            recipe === "idphoto"
              ? `Here it is — made to the ${params.spec || "document"} spec and saved to your files.`
              : "Here you go — it's on your screen and saved to your files.",
        };
      } catch (e) {
        // Every one of these is a sentence worth saying out loud as-is:
        // "add a photo first", "that's today's limit", "it needs setting up".
        const code = e.code || "";
        if (code === "no_model_photo" || code === "daily_cap" ||
            code === "no_provider" || code === "edit_failed" ||
            code === "missing_photo" || code === "missing_file") {
          return { ok: false, error: e.message, data: { code } };
        }
        console.error("try_a_look:", e.stack || e.message);
        return {
          ok: false,
          error: "That didn't come out — ask me to try it again in a moment.",
        };
      }
    },
  });
};
