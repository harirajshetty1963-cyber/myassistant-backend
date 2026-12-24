/**
 * BUILT-IN TOOLS: the profile and how the assistant behaves.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");

module.exports = function register() {
  // ---------------- PROFILE + STANDING RULES ----------------
  const userCtx = require("../users/context");

  registry.register({
    name: "update_my_profile",
    description:
      "Save personal details the user shares about THEMSELVES — profession, " +
      "organisation, location, preferred language, what to call them. Use " +
      "for 'I'm a software engineer at Acme in Mangalore', 'call me Dhanu'.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "What the user wants to be called" },
        profession: { type: "string" },
        organisation: { type: "string" },
        location: { type: "string" },
        preferred_language: { type: "string" },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const p = await userCtx.updateProfile(ctx.userId, args);
      if (!p || !p.user) return { ok: false, error: "no profile to update — sign in again" };
      return { ok: true, data: p.user, speak: "Got it." };
    },
  });

  registry.register({
    name: "add_standing_instruction",
    description:
      "Save a PERMANENT rule for how the assistant should behave — 'always " +
      "ask before sending messages', 'you can create reminders without " +
      "asking', 'never call anyone after 10pm'. Use when the user states a " +
      "lasting preference about YOUR behaviour, not a one-off request.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: { instruction: { type: "string", description: "The rule, verbatim" } },
      required: ["instruction"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      await userCtx.addInstruction(ctx.userId, args.instruction);
      return { ok: true, speak: "Understood — I'll always do that." };
    },
  });

  registry.register({
    name: "remove_standing_instruction",
    description:
      "Remove a previously saved behaviour rule when the user cancels it — " +
      "'you don't need to ask before reminders anymore'.",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: { about: { type: "string", description: "Words identifying the rule" } },
      required: ["about"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const n = await userCtx.removeInstruction(ctx.userId, args.about);
      if (!n) return { ok: false, error: "no matching rule found" };
      return { ok: true, data: { removed: n }, speak: "Done, rule removed." };
    },
  });

  registry.register({
    name: "configure_assistant",
    description:
      "Change the ASSISTANT's own identity when the user asks — its name " +
      "('I'll call you Aira'), gender presentation, or communication style " +
      "(concise/friendly/formal).",
    risk: "medium",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "New assistant name, e.g. Aira" },
        gender: { type: "string", description: "female, male or neutral" },
        style: { type: "string", description: "concise, friendly or formal" },
      },
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const before = await userCtx.getAssistantProfile(ctx.userId).catch(() => null);
      const a = await userCtx.setAssistantProfile(ctx.userId, args);

      // A VOICE CHANGE NEEDS A NEW SESSION TO BE HEARD.
      //
      // The Realtime voice is fixed when the client secret is minted
      // (ai/routes.js), once per session. Changing the profile mid-call updates
      // the database and nothing else: the user asks for a male voice, is
      // told it changed, and carries on hearing the same female one. The
      // Settings screen has the same gap — it saves and never reconnects.
      //
      // So the app is told to rebuild the session. It waits for this
      // confirmation to finish speaking first, or the sentence announcing
      // the change is cut off by the change itself.
      const voiceMoved = Boolean(a && before && a.voice !== before.voice);
      const renamed = Boolean(args.name);

      let deviceAction;
      if (renamed) deviceAction = { type: "assistant_renamed", name: a.name };
      else if (voiceMoved) deviceAction = { type: "live_voice_changed", voice: a.voice || "" };

      return {
        ok: true,
        data: a,
        // The app renames itself on the spot — settings has no name field;
        // the conversation IS how the assistant is named.
        deviceAction,
        speak: renamed
          ? `From now on I'm ${a.name}.`
          : voiceMoved
            ? "Done — give me a second to switch over."
            : "Done.",
      };
    },
  });
};
