/** The app's assistant engine as text: its main file and the parts it is split into. */
const fs = require("fs");
const path = require("path");

module.exports = function engineSource(appRoot) {
  const dir = path.join(appRoot, "lib/features/assistant/state");
  return fs.readdirSync(dir).filter((f) => /^assistant_engine\w*\.dart$/.test(f)).sort()
    .map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
};
