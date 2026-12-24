/**
 * BUILT-IN TOOLS: email.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");

module.exports = function register() {
  // ---------------- EMAIL (read + send, when asked) ----------------
  // One mailbox per user, connected in Hub → Email. Both tools answer
  // with a clear "connect it first" when no account is linked — the
  // model must relay that instead of improvising.

  registry.register({
    name: "email_read",
    description:
      "Read/summarise the user's EMAIL INBOX when asked — 'read my " +
      "mails', 'any new mail?', 'did the bank send something', 'mail " +
      "from Ravi about the invoice'. Args narrow it: from (sender name " +
      "or address), query (words in subject/body), unread_only, or uid " +
      "(read ONE full message the user picked from a previous list). " +
      "Without uid it returns the newest matching messages (sender, " +
      "subject, when, unread) — summarise those in ONE or TWO spoken " +
      "sentences, newest first; NEVER read out raw lists, addresses or " +
      "message IDs. If it reports that no mailbox is connected, tell " +
      "the user to connect their email once in the Hub → Email screen.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Sender name or address to filter by" },
        query: { type: "string", description: "Words to search in subject/body" },
        unread_only: { type: "boolean", description: "Only unread mail" },
        uid: { type: "string", description: "Read this ONE message in full (uid from an earlier email_read result, passed back EXACTLY as received)" },
        limit: { type: "number", description: "How many to fetch (default 5, max 10)" },
      },
    },
    async execute(args, ctx) {
      const email = require("../services/email");
      const uid = Number(ctx?.userId || ctx?.uid || 0);
      try {
        if (args.uid) {
          const m = await email.readBody(uid, args.uid);
          if (!m) return { ok: false, error: "couldn't fetch that message any more" };
          return { ok: true, data: m };
        }
        // A bare "read my mails" wants the TRIAGED list (marketing and
        // job-board blasts dropped); a search for a sender or words wants
        // the literal matches.
        const list = args.from || args.query || args.unread_only
          ? await email.listRecent(uid, {
              from: args.from,
              text: args.query,
              unreadOnly: Boolean(args.unread_only),
              limit: args.limit,
            })
          : await email.listImportant(uid, { limit: args.limit || 8 });
        if (!list.length) {
          return {
            ok: true,
            data: { messages: [] },
            speak: args.from || args.query
              ? "No mail matching that — want me to check the whole inbox?"
              : "Your inbox has nothing new.",
          };
        }
        return { ok: true, data: { messages: list } };
      } catch (e) {
        if (e?.code === "no_account") {
          return {
            ok: false,
            error: "no mailbox connected",
            speak:
              "Your email isn't connected yet — open the Hub, tap Email, " +
              "and link it once. After that I can read and send mail for you.",
          };
        }
        return { ok: false, error: `mailbox unreachable: ${String(e.message || e).slice(0, 120)}` };
      }
    },
  });

  registry.register({
    name: "email_recipients",
    description:
      "Who the user has emailed before, newest first, with the name they " +
      "gave each one. Call this FIRST whenever they refer to a recipient " +
      "without spelling an address — 'the same address', 'send it to him " +
      "again', 'mail my professor' — then pass the real address to " +
      "email_send so the confirmation names a person, not a pronoun. " +
      "Fast: it reads their own sent history, no mailbox access.",
    risk: "low",
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const email = require("../services/email");
      const uid = Number(ctx?.userId || 0);
      try {
        const rows = await email.recentRecipients(uid, 12);
        if (!rows.length) {
          return {
            ok: true,
            data: { recipients: [] },
            note: "No one yet — ask the user for the address this first time.",
          };
        }
        return {
          ok: true,
          data: {
            recipients: rows.map((r) => ({
              address: r.to_addr,
              name: r.to_label || "",
            })),
          },
        };
      } catch (e) {
        return { ok: false, error: `could not read sent history: ${e.message}` };
      }
    },
  });

  registry.register({
    name: "email_send",
    description:
      "SEND an email from the user's own mailbox. THIS IS THE MAIN EMAIL " +
      "SKILL — writing, not reading. 'Mail ravi@x.com that I'll be late', " +
      "'write an email to my professor asking for an extension'. " +
      "SPOKEN ADDRESSES: speech-to-text writes them out loud, so " +
      "normalise before sending — 'ravi at gmail dot com' is " +
      "ravi@gmail.com, 'dot' is '.', 'at' is '@', 'underscore' is '_', " +
      "'dash'/'hyphen' is '-', and spaces inside an address are removed. " +
      "Read the finished address back digit by digit ONLY if it sounded " +
      "ambiguous. If the user named a person with no address, ask for it " +
      "once — never invent one. Write the body yourself: short, " +
      "professional, in the user's language, normal prose with no " +
      "markdown, signed with the user's name when you know it. Read the " +
      "GIST back (who it goes to and what it says) and send only after " +
      "they agree. If it reports no mailbox is connected, point the user " +
      "to Hub → Email.",
    risk: "high",
    inputSchema: {
      type: "object",
      properties: {
        to: {
          type: "string",
          description:
            "Who it goes to: a real email address, OR — when the user " +
            "refers to someone they have mailed before — their name/label " +
            "or 'the same address'. The server resolves those against the " +
            "user's own sent history and asks only if it cannot.",
        },
        remember_as: {
          type: "string",
          description:
            "What the user calls this recipient ('my professor', 'Ravi'), when they named them. Saved so the same words work next time.",
        },
        subject: { type: "string", description: "Short subject line" },
        body: { type: "string", description: "The message body, plain text" },
      },
      required: ["to", "subject", "body"],
    },
    confirmSummary: (a) => `Email ${a.to}: ${String(a.subject || "").slice(0, 60)}`,
    async execute(args, ctx) {
      const email = require("../services/email");
      const uid = Number(ctx?.userId || ctx?.uid || 0);
      try {
        // "Send it to the same address" / "mail my professor" — resolve
        // against who this user has actually written to before.
        const who = await email.resolveRecipient(uid, args.to);
        if (who.need) {
          return {
            ok: false,
            error: `recipient unresolved — ask the user for ${who.need}`,
            speak: `What's ${who.need}?`,
          };
        }
        const out = await email.send(uid, { ...args, to: who.address });
        await email.recordSent(uid, {
          to: who.address,
          label: (args.remember_as || who.label || "").trim(),
          subject: args.subject,
          body: args.body,
          gmailId: out.messageId || "",
        });
        return {
          ok: true,
          data: { ...out, to: who.address },
          speak: out.draft
            ? `The mail is ready as a draft in your Gmail — open Gmail and tap send. To let me send directly, reconnect Google in the Hub once.`
            : `Sent — your mail to ${who.address} is on its way.`,
        };
      } catch (e) {
        if (e?.code === "no_account") {
          return {
            ok: false,
            error: "no mailbox connected",
            speak:
              "Your email isn't connected yet — open the Hub, tap Email, " +
              "and link it once. Then I can send this for you.",
          };
        }
        if (e?.code === "bad_address") {
          return { ok: false, error: "that recipient address is not a valid email address — ask the user for the correct one" };
        }
        return { ok: false, error: `send failed: ${String(e.message || e).slice(0, 120)}` };
      }
    },
  });

  // SMART EMAIL REPLIES. Owner's pick, 2026-09-23. email_send wrote a NEW
  // mail; a reply belongs in the same conversation, to the sender's
  // reply-to address, with "Re:" — which is what people mean by "reply".
  registry.register({
    name: "email_reply",
    description:
      "REPLY to an email in the user's inbox — 'reply to Ramesh's last " +
      "email and say Friday works', 'answer the HDFC mail saying I'll " +
      "visit on Monday'. Finds the newest email from that sender (or " +
      "matching `about`, or the exact `uid` email_read gave you) and sends " +
      "the reply IN THE SAME THREAD, to the right address, with a 'Re:' " +
      "subject. Write the body yourself: short, polite, professional, in " +
      "the language of the original, plain prose, signed with the user's " +
      "name when you know it. Read the gist back and send only after they " +
      "agree. Not sure which email they mean? Call email_read first and " +
      "pass its uid. No mailbox connected → point them to Hub → Email.",
    risk: "high",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Sender's name or address, as the user said it" },
        about: { type: "string", description: "Words from the subject, to pick the right email. Optional." },
        uid: { type: "string", description: "The exact message id from email_read, when you have it. Optional." },
        body: { type: "string", description: "The reply, plain text" },
      },
      required: ["body"],
    },
    confirmSummary: (a) =>
      `Reply to ${a.from || a.about || "that email"}: ${String(a.body || "").slice(0, 80)}`,
    async execute(args, ctx) {
      const email = require("../services/email");
      const uid = Number(ctx?.userId || ctx?.uid || 0);
      const body = String(args.body || "").trim();
      if (!body) return { ok: false, error: "empty reply — write the reply body first" };
      try {
        const orig = await email.findForReply(uid, {
          from: args.from, about: args.about, uid: args.uid,
        });
        if (!orig || !orig.to) {
          return {
            ok: false,
            error: "no matching email found — call email_read to find it, then pass its uid",
          };
        }
        const out = await email.send(uid, {
          to: orig.to, subject: orig.subject, body,
          inReplyTo: orig.inReplyTo, threadId: orig.threadId,
        });
        await email.recordSent(uid, {
          to: orig.to, label: orig.toName || "", subject: orig.subject,
          body, gmailId: out.messageId || "",
        }).catch(() => {});
        return {
          ok: true,
          data: { to: orig.to, subject: orig.subject, draft: Boolean(out.draft) },
          speak: out.draft
            ? "Your reply is ready as a draft in Gmail — open it and tap send."
            : `Replied to ${orig.toName || orig.to}.`,
        };
      } catch (e) {
        if (e?.code === "no_account") {
          return {
            ok: false,
            error: "no mailbox connected",
            speak: "Your email isn't connected yet — open the Hub, tap Email, and link it once.",
          };
        }
        if (e?.code === "bad_address") {
          return { ok: false, error: "the original sender's address is not usable — ask the user where to send it" };
        }
        return { ok: false, error: `reply failed: ${String(e.message || e).slice(0, 120)}` };
      }
    },
  });
};
