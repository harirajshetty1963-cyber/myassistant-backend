/**
 * A FEW AT A TIME (2026-12-25). The sweeps went through people one by one:
 * with a push or a calendar request each, twenty thousand morning briefs
 * took the better part of an hour, and no other sweep starts until the last
 * one is done, so a "meeting in 10 minutes" came after the meeting. All at
 * once would take every database connection from the people talking to their
 * assistant. AT_ONCE stays under the pool (PG_POOL_SIZE, 20), and the
 * scheduler runs these sweeps one after another, not together.
 *
 * One person's failure never stops the rest: it is counted and logged once.
 */
const AT_ONCE = 8;

async function each(list, fn, { atOnce = AT_ONCE, name = "sweep" } = {}) {
  const all = [...(list || [])];
  let next = 0, failed = 0, first = "";
  const worker = async () => {
    while (next < all.length) {
      const item = all[next++];
      try {
        await fn(item);
      } catch (e) {
        failed++;
        first = first || (e && e.message) || String(e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, all.length) }, worker));
  if (failed) console.warn(`${name}: ${failed} of ${all.length} failed, first: ${first}`);
  return { done: all.length - failed, failed };
}

module.exports = { each, AT_ONCE };
