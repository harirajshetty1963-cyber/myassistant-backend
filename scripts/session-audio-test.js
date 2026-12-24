/**
 * SESSION AUDIO (2026-12-20): a consenting user's whole conversation is one
 * stereo WAV; pieces land at their own offsets (out of order and retried
 * pieces included), events are kept with their times, the transcript and
 * cut causes come back for the panel, a non-consenting user's piece is
 * dropped, and "help improve" OFF deletes it. Needs DATABASE_URL.
 */
const assert = require("assert");
const fs = require("fs");
process.env.HELP_IMPROVE_DEFAULT = "ask";
process.env.LIVE_RECORD_DIR = process.env.LIVE_RECORD_DIR ||
  require("path").join(require("os").tmpdir(), "myassistant-session-audio-test");

(async () => {
  const db = require("../src/db");
  await db.init();
  const sessionAudio = require("../src/live/sessionAudio");
  const recorder = require("../src/live/recorder");
  const helpImprove = require("../src/users/helpImprove");
  const recent = require("../src/memory/recent");
  const u = await db.createUser({ email: `session-audio-${Date.now()}@example.test`, name: "Session Audio" });
  const uid = u.id;
  let passed = 0;
  const ok = (what) => { passed++; console.log("  ok ", what); };
  // Stereo 16 kHz: [secs] of frames, left and right set to marker values.
  const stereo = (secs, left, right) => {
    const b = Buffer.alloc(16000 * 4 * secs);
    for (let i = 0; i < 16000 * secs; i++) { b.writeInt16LE(left, i * 4); b.writeInt16LE(right, i * 4 + 2); }
    return b;
  };
  try {
    const tapeId = "tape-" + Date.now();
    const none = await sessionAudio.savePiece(uid, { tapeId, piece: 0, offsetMs: 0, rate: 16000, pcm: stereo(1, 1, 2) });
    assert.strictEqual(none, null);
    ok("no consent: nothing kept");

    await helpImprove.set(uid, true, { source: "session-audio-test" });
    const conversationId = "conv-" + Date.now();
    await recent.append(uid, "user", "book the cheapest one", { source: "ai-live", turnId: "a1", sessionId: conversationId });
    await recent.append(uid, "assistant", "The cheapest option [cut off here]", {
      source: "ai-live", turnId: "a1", sessionId: conversationId, cutCause: "voice: mic 0.21 > bar 0.12" });

    // Piece 1 first (out of order), then piece 0, then piece 0 again.
    const a = await sessionAudio.savePiece(uid, { tapeId, piece: 1, offsetMs: 2000, rate: 16000,
      pcm: stereo(2, 300, 400), events: [{ atMs: 2500, kind: "cut", detail: "voice" }], conversationId });
    const b = await sessionAudio.savePiece(uid, { tapeId, piece: 0, offsetMs: 0, rate: 16000,
      pcm: stereo(2, 100, 200), events: [{ atMs: 100, kind: "reply" }] });
    const c = await sessionAudio.savePiece(uid, { tapeId, piece: 0, offsetMs: 0, rate: 16000,
      pcm: stereo(2, 100, 200), events: [{ atMs: 100, kind: "reply" }] });
    assert.ok(a.id > 0 && a.id === b.id && b.id === c.id, "one row");
    const row = await recorder.get(a.id);
    const wav = fs.readFileSync(row.file);
    assert.strictEqual(wav.toString("ascii", 0, 4), "RIFF");
    assert.strictEqual(wav.readUInt16LE(22), 2);
    assert.strictEqual(wav.readUInt32LE(24), 16000);
    assert.strictEqual(wav.readUInt32LE(40), 16000 * 4 * 4, "4 s of data");
    assert.strictEqual(wav.length, 44 + 16000 * 4 * 4);
    assert.strictEqual(wav.readInt16LE(44), 100);
    assert.strictEqual(wav.readInt16LE(46), 200);
    assert.strictEqual(wav.readInt16LE(44 + 16000 * 4 * 2), 300, "piece 1 at 2 s");
    assert.strictEqual(wav.readInt16LE(44 + 16000 * 4 * 2 + 2), 400);
    assert.ok(Math.abs(row.duration_ms - 4000) < 2);
    ok("pieces land at their offsets in one stereo WAV; a retry does not grow it");

    const listed = (await recorder.list({ userId: uid })).find((r) => Number(r.id) === Number(a.id));
    const evs = sessionAudio.flatEvents(listed.events);
    assert.deepStrictEqual(evs.map((e) => e.kind), ["reply", "cut"]);
    assert.strictEqual(listed.conversation_id, conversationId);
    ok("events kept once each, in time order, with the conversation id");

    const words = await sessionAudio.transcript(row);
    assert.strictEqual(words.length, 2);
    assert.strictEqual(words[1].cut_cause, "voice: mic 0.21 > bar 0.12");
    ok("the transcript comes back with each cut-off's cause");

    await assert.rejects(sessionAudio.savePiece(uid, { tapeId, piece: 2, offsetMs: 3600_000, rate: 16000, pcm: stereo(1, 1, 1) }), /too far ahead/);
    await assert.rejects(sessionAudio.savePiece(uid, { tapeId, piece: 2, offsetMs: 4000, rate: 24000, pcm: stereo(1, 1, 1) }));
    await assert.rejects(sessionAudio.savePiece(uid, { tapeId, piece: 2, offsetMs: 4000, rate: 16000, pcm: Buffer.alloc(6) }));
    ok("a changed rate or a broken frame is refused");

    await helpImprove.set(uid, false, { source: "session-audio-test" });
    await helpImprove.applyOptOut(uid);
    assert.strictEqual(await recorder.get(a.id), null);
    assert.ok(!fs.existsSync(row.file));
    ok("help improve OFF removes the conversation audio");
  } finally {
    await require("../src/routes/privacy").deleteUserEverywhere(uid, { reason: "session-audio-test" }).catch(() => {});
  }
  console.log(`\n${passed} passed`);
  process.exit(0);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
