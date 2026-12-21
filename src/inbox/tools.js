/**
 * INBOX TRIAGE BY VOICE (2026-12-21).
 *
 *   inbox_triage  "what needs my reply", "anything I have to answer",
 *                 "who hasn't replied to me", "sort my inbox"
 *
 * Says the counts and who is waiting; the phone opens the triage sheet
 * (deviceAction 'show_inbox_triage') when it knows it.
 */
const { triage, speakTriage } = require("./triage");

function registerInboxTools(registry) {
  registry.register({
    name: "inbox_triage",
    description:
      "SORT THE INBOX — which emails need the user's reply, which are just FYI, and which " +
      "mails THEY sent that nobody has answered yet: 'what needs my reply', 'anything I " +
      "have to answer', 'sort my inbox', 'who hasn't replied to me', 'am I waiting on " +
      "anyone', 'any follow-ups pending'. Say the counts and who is waiting, never the whole " +
      "list (it is on screen). To read or answer ONE email use email_read / email_reply; to " +
      "nudge someone who hasn't replied, draft with email_reply after the user says so.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        refresh: { type: "boolean", description: "true to re-check the inbox now instead of the last few minutes' view" },
      },
    },
    async execute(args, ctx) {
      const uid = Number(ctx && ctx.userId);
      if (!Number.isInteger(uid) || uid <= 0) return { ok: false, error: "not signed in" };
      const t = await triage(uid, { force: args?.refresh === true });
      if (!t.connected) {
        return { ok: false, error: "no mailbox connected", speak: speakTriage(t) };
      }
      return {
        ok: true,
        speak: speakTriage(t),
        data: {
          needsReply: t.needsReply.map((m) => ({ uid: m.uid, from: m.from, subject: m.subject, why: m.why, hint: m.hint })),
          waiting: t.waiting.map((w) => ({ uid: w.uid, to: w.to, subject: w.subject, sentAt: w.sentAt })),
          fyiCount: t.fyi.length,
          failed: t.failed,
        },
        // Subjects and snippets are other people's words (SEC-H4).
        untrusted: true,
        deviceAction: { type: "show_inbox_triage" },
      };
    },
  });
}

module.exports = { registerInboxTools };
