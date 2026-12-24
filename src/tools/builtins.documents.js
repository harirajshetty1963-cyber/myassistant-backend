/**
 * BUILT-IN TOOLS: people's documents.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const mem = require("../memory/service");
const registry = require("./registry");
const docs = require("../docs/store");
const people = require("../clients/store");

module.exports = function register() {
  registry.register({
    name: "list_person_documents",
    description:
      "List documents linked to a person, e.g. 'show me Ravi's documents'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Person's name" },
        show: {
          type: "boolean",
          description:
            "Default true: the documents POP UP full-screen. Pass false " +
            "when only locating them as a step toward another action — " +
            "nothing should open unless the user asked to SEE them.",
        },
      },
      required: ["name"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const found = await mem.findPerson(ctx.userId, args.name);
      if (!found) return { ok: false, error: `no person named ${args.name}` };
      // recallAbout gathers the full set (person + their cases) but only
      // compact rows; re-fetch those ids so the app gets the real document
      // shape (mime, filename, dates) its cards and gallery render from.
      const profile = await mem.recallAbout(ctx.userId, found.name);
      const ids = (profile ? profile.documents : []).map((d) => d.id);
      if (!ids.length) return { ok: false, error: `no documents stored for ${found.name}` };
      const { query } = require("../db");
      const rows = await query(
        `SELECT * FROM documents WHERE user_id=$1 AND id = ANY($2::bigint[])
          ORDER BY created_at DESC LIMIT 50`,
        [ctx.userId, ids]
      );
      const all = rows.map(docs.toClient);
      const out = { ok: true, data: all };
      if (args.show !== false) {
        out.deviceAction = { type: "documents", documents: all };
      }
      return out;
    },
  });

  // ---------------- DOCUMENTS ----------------

  registry.register({
    name: "search_documents",
    description:
      "Search the user's saved documents (receipts, reports, notices) by text.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "What to look for" } },
      required: ["query"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      // searchDocuments returns {hits, exact}, not a bare array — the old
      // .length check on the object made this tool report "no matching
      // documents" for EVERY query.
      const r = await docs.searchDocuments(ctx.userId, args.query);
      const list = (r && r.hits) || [];
      if (!list.length) return { ok: false, error: "no matching documents" };
      return { ok: true, data: list.map(docs.toClient) };
    },
  });

  // ---------------- PRODUCTIVITY ----------------

  registry.register({
    name: "search_flights",
    // Hidden without an airline API key, so the model searches instead.
    available: () => Boolean(require("./flights").provider()),
    description:
      "Find real flights between two cities on a date. Use for 'next flight " +
      "from Bangalore to Delhi', 'flights to Mumbai tomorrow'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Origin city or 3-letter airport code" },
        to: { type: "string", description: "Destination city or 3-letter airport code" },
        date: { type: "string", description: "Departure date YYYY-MM-DD; omit for tomorrow" },
        adults: { type: "integer", description: "Passengers, default 1" },
      },
      required: ["from", "to"],
    },
    async execute(args) {
      return require("./flights").search(args);
    },
  });

  registry.register({
    name: "find_document",
    description:
      "Find a specific document, optionally belonging to a person — e.g. " +
      "'find Ravi's court notice', 'show me the electricity bill'. Searches " +
      "INSIDE document contents, not just titles. ONLY the user's OWN saved " +
      "files: a public document they want to read — a judgment ('Arnesh " +
      "Kumar vs State of Bihar pdf'), an Act, a government form, a circular, " +
      "a research paper — is open_public_pdf.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What the document is, e.g. 'court notice'" },
        person: { type: "string", description: "Whose document, if the user named someone" },
        show: {
          type: "boolean",
          description:
            "Default true: the matches POP UP full-screen on the user's " +
            "phone. Pass false when you are only locating a document as a " +
            "step toward something else (sending it, answering a question " +
            "about it) — nothing should open unless the user asked to SEE it.",
        },
      },
      required: ["query"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const intel = require("../docs/intelligence");
      const r = await intel.findDocuments(ctx.userId, args.query, { person: args.person });
      if (!r.found) {
        // A person who HAS documents, just none matching this query: say
        // so and point at the listing tool, instead of a bare "nothing"
        // that reads as an empty file.
        if (args.person) {
          const p = await mem.findPerson(ctx.userId, args.person);
          const prof = p && (await mem.recallAbout(ctx.userId, p.name));
          const n = prof ? prof.documents.length : 0;
          if (n > 0) {
            return {
              ok: false,
              error:
                `nothing matching "${args.query}" among ${p.name}'s ${n} saved ` +
                `document(s) — call list_person_documents to show them all`,
            };
          }
        }
        return {
          ok: false,
          error: r.scope
            ? `no documents for ${r.scope} matching that`
            : "no matching documents",
          data: {
            hint:
              "Not among their saved files. If this is a PUBLIC document " +
              "(a court judgment, an Act, a government form or circular, a " +
              "paper), call open_public_pdf with the same words now instead " +
              "of saying it was not found.",
          },
        };
      }
      const out = { ok: true, data: r.documents };
      if (args.show !== false) {
        // The cards, not the ranked rows: the gallery picks PDF / video /
        // image from each document's mime.
        out.deviceAction = { type: "documents", documents: r.cards || r.documents };
      }
      return out;
    },
  });

  registry.register({
    name: "get_last_document",
    description:
      "Read the user's MOST RECENTLY saved document or scan — its title, " +
      "summary and full extracted text — and show it on their screen. Use " +
      "whenever they ask about 'the image/photo/document I just scanned', " +
      "'what does it say', 'tell me about that picture I saved'. Answer " +
      "their questions FROM the returned text. A document that arrived by " +
      "email is left out unless from_email is true — 'the bill I just " +
      "forwarded', 'the email that came in'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        from_email: { type: "boolean", description: "True for the newest document that arrived by email (a forwarded bill or ticket)." },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { one } = require("../db");
      // "The photo I just scanned" must never be a bill that happened to
      // arrive by email a second later: email documents only when asked.
      const d = await one(
        `SELECT * FROM documents WHERE user_id=$1 AND source ${args && args.from_email === true ? "=" : "<>"} 'email'
          ORDER BY created_at DESC LIMIT 1`,
        [ctx.userId]
      );
      if (!d) return { ok: false, error: "no documents saved yet" };
      const client = docs.toClient(d);
      const fullText = String(d.full_text || "").trim();
      return {
        ok: true,
        data: {
          ...client,
          full_text: fullText.slice(0, 4000),
          // The vision pass runs seconds after upload; be honest if the
          // user asks before it lands instead of hallucinating contents.
          ...(fullText
            ? {}
            : {
                status:
                  "still being analyzed — the text will be readable in a few seconds; say so and offer to check again",
              }),
        },
        deviceAction: { type: "documents", documents: [client] },
      };
    },
  });

  registry.register({
    name: "associate_document",
    description:
      "Link the most recent (or a named) document to a person in memory and/or " +
      "a case — 'this document belongs to Ravi's case'. If the person is one of " +
      "the user's saved clients/patients the document is filed in that case " +
      "file (prefer file_document_under_client for that).",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        document_id: { type: "integer", description: "Omit to use the newest document" },
        person: { type: "string" },
        case_title: { type: "string" },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const intel = require("../docs/intelligence");
      const { one } = require("../db");
      let id = args.document_id;
      if (!id) {
        // Never an email document by default (docs/store latestDocumentId).
        id = await docs.latestDocumentId(ctx.userId);
        if (!id) return { ok: false, error: "no documents saved yet" };
      }
      // If the named person is one of the user's REAL clients/patients the
      // document belongs in that case file — same path as
      // file_document_under_client, so either tool the model picks lands
      // the file in the right place (or asks when the name is ambiguous).
      if (args.person) {
        const r = await people.resolveByName(ctx.userId, args.person);
        if (r.ambiguous) {
          return {
            ok: false,
            error: "ambiguous_client",
            data: { candidates: r.ambiguous.map((c) => ({ id: c.id, name: c.name, kind: c.kind })) },
            speak: "Which one do you mean: " + r.ambiguous.map((c) => c.name).join(" or ") + "?",
          };
        }
        if (r.client) return fileUnderClient(ctx.userId, id, r.client);
      }
      const out = await intel.associate(ctx.userId, id, {
        person: args.person || null,
        caseTitle: args.case_title || null,
      });
      if (!out.person && !out.case) {
        return { ok: false, error: "name a person or case to link it to" };
      }
      return { ok: true, data: out, speak: "Linked." };
    },
  });

  /** Shared by file_document_under_client and associate_document: move a
   *  document into a client's case file and VERIFY it landed there before
   *  reporting success. Returns a tool result. */
  async function fileUnderClient(userId, docId, client) {
    const before = await docs.getDocument(userId, docId);
    if (!before) return { ok: false, error: "that document no longer exists" };
    const linked = await people.linkDocument(userId, docId, client.id);
    const after = linked ? await docs.getDocument(userId, docId) : null;
    if (!after || Number(after.client_id) !== Number(client.id)) {
      return { ok: false, error: `could not file the document under ${client.name} — it was NOT moved` };
    }
    const shape = docs.toClient(after);
    const movedFrom = before.client_id && Number(before.client_id) !== Number(client.id)
      ? await people.getClient(userId, before.client_id)
      : null;
    return {
      ok: true,
      data: {
        client: { id: Number(client.id), name: client.name, kind: client.kind },
        document: shape,
        movedFrom: movedFrom ? movedFrom.name : null,
      },
      // The app refreshes the case file / document lists on this event.
      deviceAction: {
        type: "document_filed",
        client: { id: Number(client.id), name: client.name, kind: client.kind },
        document: shape,
      },
      speak: `Filed under ${client.name}.`,
    };
  }

  registry.register({
    name: "file_document_under_client",
    description:
      "File a saved document into one of the user's EXISTING clients/patients' " +
      "case files — 'save this in Manish's section', 'put this under patient " +
      "Ravi', 'this report belongs to Manish', 'move it to Sharma's file'. " +
      "'This/it' means the document the user just captured or saved (omit " +
      "document_id). Resolves the name against the user's REAL client list: " +
      "it never creates a client. If the name matches nobody, tell the user so " +
      "and offer to add the person from the Clients screen; if it is ambiguous, " +
      "ask which one. Do NOT open the camera for this — the document already " +
      "exists. Report success ONLY when this tool returns ok:true.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        client_name: { type: "string", description: "The patient/client's name as the user said it." },
        client_id: { type: "integer", description: "Use instead of client_name when the id is already known (e.g. from an ambiguity answer)." },
        document_id: { type: "integer", description: "Omit for the most recently saved/captured document." },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const { one } = require("../db");

      // 1. Which client — by id, else by an unambiguous name match.
      let client = null;
      if (args.client_id) {
        client = await people.getClient(ctx.userId, args.client_id);
        if (!client) return { ok: false, error: "no client with that id" };
      } else {
        const name = String(args.client_name || "").trim();
        if (!name) return { ok: false, error: "client_name or client_id is required" };
        const r = await people.resolveByName(ctx.userId, name);
        if (r.none) {
          const total = await people.countClients(ctx.userId);
          return {
            ok: false,
            error: "no_such_client",
            data: {
              searched: name,
              hint: total
                ? `none of the user's ${total} saved clients/patients is named "${name}". Nothing was filed and no record was created — offer to add them from the Clients screen first.`
                : "the user has no saved clients/patients yet. Nothing was filed — tell them to add the person from the Clients screen first.",
            },
          };
        }
        if (r.ambiguous) {
          return {
            ok: false,
            error: "ambiguous_client",
            data: { candidates: r.ambiguous.map((c) => ({ id: c.id, name: c.name, kind: c.kind })) },
            speak: "Which one do you mean: " + r.ambiguous.map((c) => c.name).join(" or ") + "?",
          };
        }
        client = r.client;
      }

      // 2. Which document — explicit id, else the newest one.
      let docId = args.document_id;
      if (!docId) {
        // Never a stranger's emailed document into a patient's case file.
        docId = await docs.latestDocumentId(ctx.userId);
        if (!docId) return { ok: false, error: "no documents saved yet — capture or upload one first" };
      }
      return fileUnderClient(ctx.userId, docId, client);
    },
  });
};
