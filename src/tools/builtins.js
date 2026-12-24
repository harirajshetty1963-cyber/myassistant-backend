/**
 * BUILT-IN TOOLS — existing capabilities, exposed to the agent runtime.
 *
 * Every tool here WRAPS a module that already worked (weather, news,
 * places, currency, reminders, documents, people, calls). Nothing is
 * reimplemented and nothing is faked: if an integration is missing, the
 * tool says so honestly rather than returning a pretend result (§28).
 */
const registry = require("./registry");
const { reverseGeocode } = require("./builtins.shared");

let registered = false;

// One file per family of tools, in the order the model sees them.
const FAMILIES = [
  require("./builtins.info"),
  require("./builtins.memory"),
  require("./builtins.documents"),
  require("./builtins.reminders"),
  require("./builtins.profile"),
  require("./builtins.email"),
  require("./builtins.money"),
  require("./builtins.calls"),
  require("./builtins.phone"),
  require("./builtins.create"),
  require("./builtins.apps"),
  require("./builtins.search"),
  require("./builtins.calendar"),
  require("./builtins.web"),
  require("./builtins.messages"),
  require("./builtins.orders"),
  require("./builtins.practice"),
  require("./builtins.history"),
];

function registerBuiltins() {
  if (registered) return; // idempotent: tests and boot both call this
  registered = true;

  // Reference knowledge (law, government services, money, health, travel)
  // is ONE retrieval-grounded tool over many domain packs — see
  // tools/knowledge.js for why it is not one tool per domain.
  require("./knowledge").registerKnowledgeTools();

  // Momentum: Today's 3, habits, focus and "how am I doing?" (2026-09-25).
  require("../momentum/tools").registerMomentumTools(registry);

  // Photo cards and the Poster Studio are gone (owner, 2026-10-02): a card
  // or poster is generate_image, OpenAI's image model, directly.

  // Shortcuts (2026-09-27): "office mode" — one word, several things. App
  // build 120+.
  require("../shortcuts/tools").registerShortcutTools(registry);

  // The shopping list (2026-09-29): anything they want to buy, one list,
  // handed to the right shopping app at the end. And the kitchen pantry,
  // kept by voice. The tools that need the new app screens ask for build
  // 124.
  require("../shopping").registerShoppingTools(registry);
  require("../kitchen").registerKitchenTools(registry);
  // Jyotish by voice (2026-11-22): birth details told → chart cast, saved, explained; readings.
  require("../jyotish").registerJyotishTools(registry);
  // Connected apps (2026-10-14): what happened in the apps the user built.
  require("../platform").registerPlatformTools(registry);

  for (const register of FAMILIES) register();

  // Photo edits (2026-09-30): edit_my_photo — src/tools/editMyPhoto.js.
  require("./editMyPhoto").registerEditMyPhoto(registry);

  // "Play my morning" and meeting prep (2026-09-30): play_daily_brief and
  // prepare_meeting — src/meetings/tools.js.
  require("../meetings/tools").registerBriefMeetingTools(registry);

  // "Plan my day" by voice (2026-12-21): plan_day — src/workspace/tools.js.
  require("../workspace/tools").registerWorkspaceTools(registry);

  // "What needs my reply" (2026-12-21): inbox_triage — src/inbox/tools.js.
  require("../inbox/tools").registerInboxTools(registry);

  // "How was my week" (2026-12-21): week_review — src/proactive/weekReview.js.
  require("../proactive/weekReview").registerWeekReviewTool(registry);
}

module.exports = { registerBuiltins, reverseGeocode };
