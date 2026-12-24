/**
 * THE WHOLE CONVERSATION, ON ONE TIMELINE (2026-12-20).
 * -----------------------------------------------------
 * The per-turn files (turnAudio.js) hold the user's words up to the moment
 * she answers, then her reply, one after the other. What the microphone
 * heard WHILE SHE SPOKE was never kept, and that is exactly where a reply
 * gets cut off. The owner could not hear what stopped her.
 *
 * Now the phone keeps the whole session: the microphone on the LEFT
 * channel and her voice on the RIGHT, sample-aligned on the phone's own
 * clock, and sends it in pieces (about every 30 s, and at the end). Each
 * piece says where it sits (offset_ms); this module writes it at that
 * place in one WAV per conversation, so a lost piece is a silent gap, a
 * retried piece lands on itself, and a crash loses at most one piece.
 *
 * Events ride along with each piece: every cut-off with its cause (voice,
 * button, closed, dropped, server), at its time in the file, so the admin
 * panel can jump to the moment and listen.
 *
 * Same table, consent gate, retention and erasure as every recording.
 */
const fs = require("fs");
const path = require("path");
const { query, run } = require("../db");
const recorder = require("./recorder");

const HEADER = 44;
/** One conversation's file stops growing here (about 75 min at 16 kHz). */
const MAX_FILE_BYTES = 300 * 1024 * 1024;
/** One piece's audio (a 30 s piece at 24 kHz stereo is 2.9 MB). */
const MAX_GAP_MS = 15 * 60_000;
const MAX_PIECE_BYTES = 8 * 1024 * 1024;

let migrated = null;
function migrate() {
  if (!migrated) {
    migrated = recorder.migrate().then(() => run(`
      ALTER TABLE live_recordings ADD COLUMN IF NOT EXISTS events JSONB;
      ALTER TABLE live_recordings ADD COLUMN IF NOT EXISTS conversation_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE live_recordings ADD COLUMN IF NOT EXISTS rate INTEGER NOT NULL DEFAULT 0;
    `)).catch((e) => {
      migrated = null;
      throw e;
    });
  }
  return migrated;
}

/** The row key: one per phone session ("tape"). */
function sessionKey(tapeId) {
  const id = String(tapeId || "").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
  return id ? `conv:${id}` : "";
}

/** A 44-byte header for [dataBytes] of 16-bit stereo PCM at [rate]. */
function wavHeader(rate, dataBytes) {
  const h = Buffer.alloc(HEADER);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

/** Only what the panel needs from an event, bounded. */
function cleanEvents(list, piece) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 200).map((e) => {
    const ev = { piece, atMs: Math.max(0, Math.round(Number(e && e.atMs) || 0)),
      kind: String((e && e.kind) || "").replace(/[^a-z_]/gi, "").slice(0, 24) || "event" };
    const detail = String((e && e.detail) || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 240);
    if (detail) ev.detail = detail;
    return ev;
  });
}

/** Serialises the writes to one file (pieces can arrive together). */
const chains = new Map();
function inTurn(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(key, next);
  next.finally(() => { if (chains.get(key) === next) chains.delete(key); }).catch(() => {});
  return next;
}

/**
 * Stores one piece for a consenting user. Returns { id } or null when the
 * user has not opted in. Throws on bad input.
 */
async function savePiece(userId, { tapeId, piece, offsetMs, startedAt, rate, pcm, events, conversationId }) {
  const uid = Number(userId);
  const key = sessionKey(tapeId);
  if (!(uid > 0) || !key) throw new Error("tape_id required");
  const r = Number(rate);
  if (![8000, 16000, 24000].includes(r)) throw new Error("bad rate");
  const audio = Buffer.isBuffer(pcm) ? pcm : Buffer.alloc(0);
  if (audio.length > MAX_PIECE_BYTES) throw new Error("audio too large");
  if (audio.length % 4) throw new Error("audio is not 16-bit stereo");
  const off = Math.max(0, Math.round(Number(offsetMs) || 0));
  const n = Math.max(0, Math.round(Number(piece) || 0));
  if (!await require("../users/helpImprove").allowsReview(uid)) return null;
  await migrate();

  return inTurn(key, async () => {
    const at = Number(startedAt) > 0 ? Number(startedAt) : Date.now();
    let [row] = await query(
      `SELECT id, user_id, file, rate FROM live_recordings WHERE session_id = $1`, [key]);
    if (row && Number(row.user_id) !== uid) throw new Error("not yours");
    if (!row) {
      const day = new Date(at).toISOString().slice(0, 10);
      const dir = path.join(recorder.ROOT, day);
      await fs.promises.mkdir(dir, { recursive: true });
      const file = path.join(dir, `conv-${uid}-${at}-${Math.random().toString(36).slice(2, 8)}.wav`);
      await fs.promises.writeFile(file, wavHeader(r, 0));
      const ins = await query(
        `INSERT INTO live_recordings
           (user_id, session_id, started_at, duration_ms, bytes, file, format, turns, state, events, conversation_id, rate)
         VALUES ($1,$2,$3,0,$4,$5,'wav',0,'ready','{}'::jsonb,$6,$7)
         ON CONFLICT (session_id) DO NOTHING
         RETURNING id, user_id, file, rate`,
        [uid, key, at, HEADER, file, String(conversationId || "").slice(0, 80), r]);
      if (!ins.length) {
        await fs.promises.unlink(file).catch(() => {});
        [row] = await query(`SELECT id, user_id, file, rate FROM live_recordings WHERE session_id = $1`, [key]);
      } else row = ins[0];
    }
    if (Number(row.rate) && Number(row.rate) !== r) throw new Error("rate changed mid-conversation");

    // The piece goes at its own place: a frame is 4 bytes, so the offset is
    // rounded to whole frames.
    const pos = HEADER + Math.round(off * r / 1000) * 4;
    let size = (await fs.promises.stat(row.file)).size;
    // Pieces arrive out of order, but never far past what is there: a wrong
    // offset would make a file of hours of silence (2026-12-24).
    if (pos > size + MAX_GAP_MS * r / 1000 * 4) throw new Error("offset too far ahead");
    if (pos + audio.length <= MAX_FILE_BYTES && audio.length) {
      const fh = await fs.promises.open(row.file, "r+");
      try {
        await fh.write(audio, 0, audio.length, pos);
        size = (await fh.stat()).size;
        await fh.write(wavHeader(r, size - HEADER), 0, HEADER, 0);
      } finally {
        await fh.close();
      }
    }
    const evs = cleanEvents(events, n);
    await run(
      `UPDATE live_recordings
          SET bytes = $2, duration_ms = $3,
              events = COALESCE(events, '{}'::jsonb) || jsonb_build_object($4::text, $5::jsonb),
              conversation_id = CASE WHEN $6 <> '' THEN $6 ELSE conversation_id END
        WHERE id = $1`,
      [row.id, size, Math.round((size - HEADER) / 4 * 1000 / r), String(n), JSON.stringify(evs),
        String(conversationId || "").slice(0, 80)]);
    return { id: row.id };
  });
}

/** The events of a conversation row, in time order, one list. */
function flatEvents(events) {
  if (!events || typeof events !== "object") return [];
  return Object.values(events).flat().filter(Boolean).sort((a, b) => a.atMs - b.atMs);
}

/** The words of a conversation row, for the panel (oldest first). */
async function transcript(row) {
  if (!row || !row.conversation_id) return [];
  return query(
    `SELECT role, text, created_at, cut_cause, turn_id FROM conversation_turns
      WHERE user_id = $1 AND session_id = $2 ORDER BY id ASC LIMIT 400`,
    [row.user_id, row.conversation_id]).catch(() => []);
}

module.exports = { savePiece, sessionKey, wavHeader, cleanEvents, flatEvents, transcript, migrate };
