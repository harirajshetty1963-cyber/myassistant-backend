/**
 * CALLS UNDER WAY, KEPT IN THE DATABASE (2026-12-25).
 *
 * A placed call lives in agentCall's memory until the calling service
 * reports how it went. A restart in between (every deploy is one) lost it:
 * the report arrived for a call nobody knew, and the user was told, twenty
 * minutes later, that no result was received from a call that had gone
 * through. One row per call here, written when it is dialled and removed
 * when it is settled, lets the next process pick the report up.
 *
 * Holds a number, a name and a message, so it never outlives the call:
 * settled calls are removed at once and the rest within a day.
 */
const db = require("../db");

const KEEP_MS = 24 * 3600_000;
let ready = null;

function migrate() {
  if (!ready) {
    ready = db.query(`
      CREATE TABLE IF NOT EXISTS agent_call_live (
        id TEXT PRIMARY KEY,
        user_id INTEGER,
        exec_id TEXT NOT NULL DEFAULT '',
        rec JSONB NOT NULL,
        updated_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_call_live_exec ON agent_call_live(exec_id);
      CREATE INDEX IF NOT EXISTS idx_agent_call_live_user ON agent_call_live(user_id);
    `).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

/** Writes for one call happen in the order they were asked for. */
const chains = new Map();
function inOrder(id, fn) {
  const next = (chains.get(id) || Promise.resolve()).then(fn).catch((e) =>
    console.warn("agent-call: the call under way was not saved:", e.message));
  chains.set(id, next);
  next.finally(() => { if (chains.get(id) === next) chains.delete(id); });
  return next;
}

/** Never throws: a call must not fail because it could not be noted. */
function save(rec) {
  if (rec.savedAt) rec.savedAt = Date.now(); // heard of again since the restart
  const { retryTimer, ...plain } = rec; // a timer is this process's own
  const json = JSON.stringify(plain);
  return inOrder(rec.id, async () => {
    await migrate();
    await db.run(
      `INSERT INTO agent_call_live (id, user_id, exec_id, rec, updated_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET exec_id = EXCLUDED.exec_id, rec = EXCLUDED.rec, updated_at = EXCLUDED.updated_at`,
      [rec.id, rec.userId ? Number(rec.userId) : null, String(rec.bolnaExec || ""), json, Date.now()]);
  });
}

function remove(id) {
  return inOrder(id, async () => {
    await migrate();
    await db.run("DELETE FROM agent_call_live WHERE id = $1", [id]);
  });
}

/** Calls nothing ever reported on. */
async function purge(now = Date.now()) {
  await migrate();
  await db.run("DELETE FROM agent_call_live WHERE updated_at < $1", [now - KEEP_MS]);
}

async function find(column, value) {
  if (!value) return null;
  await migrate();
  const r = await db.one(`SELECT rec, updated_at FROM agent_call_live WHERE ${column} = $1 AND updated_at > $2`,
    [String(value), Date.now() - KEEP_MS]);
  return r ? { ...r.rec, savedAt: Number(r.updated_at) } : null;
}
const byExec = (execId) => find("exec_id", execId);
const byId = (id) => find("id", id);

module.exports = { save, remove, purge, byExec, byId, migrate };
