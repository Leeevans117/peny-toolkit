// Level dialogue + duck music: the order of the two passes, the In to Out range handed to
// both, and stopping. The passes themselves are stubbed here; each has its own end-to-end
// tests against a fake Premiere (tools/level-dialogue-test, tools/music-duck-test).
//   node --test tools/dialogue-and-music-test/dialogue-and-music.test.js
var test = require("node:test"), assert = require("node:assert/strict");
var fs = require("fs"), os = require("os"), path = require("path");
var SKILL = path.join(__dirname, "..", "..", "skills", "dialogue-and-music");

function harness(opts) {
  var calls = [], progress = [], status = [];
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "dm-")), real = os.homedir;
  os.homedir = function () { return home; };
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var mod = require(path.join(SKILL, "panel.js"))({
    status: function (t) { status.push(t); }, progress: function (p) { progress.push(p); }, log: function () {},
    skillAction: function (skill, action, p) {
      calls.push({ skill: skill, action: action, p: p });
      if (p.jsxAction === "range") return Promise.resolve({ ok: true, details: opts.inOut || { a: 0, b: 100, set: false } });
      if (skill === "level-dialogue" && action === "front") return Promise.resolve(opts.front || { ok: true, details: { sequenceId: p.sequenceId } });
      if (skill === "level-dialogue") return Promise.resolve(opts.dialogue || { ok: true, summary: "3 clips levelled.", details: { workFolder: "/d", sequenceId: "7" } });
      ["copy", "scan", "nat", "gain", "keys", "report"].forEach(function (s) { p.onStep(s); });
      return Promise.resolve(opts.music || { ok: true, summary: "Ducked 2 of 2 music clip(s).", details: { workFolder: "/m" } });
    }
  });
  return { mod: mod, calls: calls, progress: progress, status: status, home: home, done: function () { os.homedir = real; } };
}

test("dialogue first, then music on the same copy, with one bar and one summary", async function () {
  var h = harness({});
  try {
    var r = await h.mod.actions.run({ tracks: "A5-A17", check: "A18", musicTracks: "A1-A4", inOut: false });
    assert.equal(r.ok, true, r.error);
    // Range (read only, for the length), levelling, the levelled copy back in front, music.
    assert.deepEqual(h.calls.map(function (c) { return c.skill + "/" + c.action + (c.p.jsxAction ? ":" + c.p.jsxAction : ""); }),
      ["music-duck/run:range", "level-dialogue/run", "level-dialogue/front", "music-duck/run"]);
    var lv = h.calls[1], mu = h.calls[3];
    assert.equal(lv.p.tracks, "A5-A17"); assert.ok(!lv.p.skipNat, "NAT levelled too (Lee, 14 Dec 19:09)"); assert.equal(lv.p.check, "A18"); assert.equal(lv.p.inOut, false); assert.equal(lv.p.ame, true);
    assert.equal(h.calls[2].p.sequenceId, "7", "the copy Level Dialogue levelled, by its id");
    assert.equal(mu.p.embedded, true, "Duck Music draws no bar of its own");
    assert.equal(mu.p.musicTracks, "A1-A4"); assert.equal(mu.p.dialogueTracks, "A5-A17");
    assert.match(r.summary, /^Dialogue: 3 clips levelled\.\nMusic: Ducked 2 of 2/);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    assert.equal(rep.dialogue.workFolder, "/d"); assert.equal(rep.music.workFolder, "/m");
    var titles = {}; h.progress.forEach(function (p) { titles[p.title] = 1; });
    assert.deepEqual(Object.keys(titles), ["Level dialogue + duck music"]);
    var last = h.progress[h.progress.length - 1];
    assert.equal(last.event, "finished"); assert.equal(last.finished, last.total); assert.equal(last.failed, 0);
  } finally { h.done(); }
});

test("In to Out: read once before anything changes and handed to both passes", async function () {
  var h = harness({ inOut: { a: 20, b: 60, set: true } });
  try {
    var r = await h.mod.actions.run({ inOut: true });
    assert.equal(r.ok, true, r.error);
    assert.equal(h.calls[0].skill, "music-duck"); assert.equal(h.calls[0].p.jsxAction, "range");
    assert.deepEqual(h.calls[1].p.range, { a: 20, b: 60, set: true }); assert.equal(h.calls[1].p.inOut, true);
    assert.deepEqual(h.calls[3].p.range, { a: 20, b: 60, set: true }); assert.equal(h.calls[3].p.inOut, true);
  } finally { h.done(); }
});

test("In to Out ticked with none marked: stops before either pass", async function () {
  var h = harness({});
  try {
    var r = await h.mod.actions.run({ inOut: true });
    assert.equal(r.ok, false); assert.match(r.error, /no In or Out point is marked.*nothing was changed/);
    assert.equal(h.calls.length, 1, "only the read-only range read");
  } finally { h.done(); }
});

test("dialogue stops: music not touched; music stops: says the dialogue is levelled", async function () {
  var h = harness({ dialogue: { ok: false, error: "Level Dialogue stopped: [scan] boom" } });
  try {
    var r = await h.mod.actions.run({});
    assert.equal(r.ok, false); assert.match(r.error, /Level dialogue stopped, so the music was not touched\. Level Dialogue stopped: \[scan\] boom/);
    assert.deepEqual(h.calls.map(function (c) { return c.skill; }), ["music-duck", "level-dialogue"], "only the range read, then the dialogue pass");
    assert.equal(h.progress[h.progress.length - 1].failed, 1);
  } finally { h.done(); }
  var h2 = harness({ music: { ok: false, error: "Duck music stopped: no NAT" } });
  try {
    var r2 = await h2.mod.actions.run({});
    assert.equal(r2.ok, false); assert.match(r2.error, /Music: stopped: Duck music stopped: no NAT \(the dialogue is levelled on the copy; nothing saved\)/);
  } finally { h2.done(); }
});

test("Duck Music's inputs are checked before the dialogue pass starts", async function () {
  var h = harness({});
  try {
    var r = await h.mod.actions.run({ musicTracks: "A1-A", tracks: "A5-A17" });
    assert.equal(r.ok, false); assert.match(r.error, /Music tracks "A1-A" not understood.*Nothing was changed/);
    var r2 = await h.mod.actions.run({ musicTracks: "A1-A4", dipDb: "-14db", upRamp: "ten" });
    assert.equal(r2.ok, false); assert.match(r2.error, /Fade up "ten" not understood/);
    assert.equal(h.calls.length, 0);
    var r3 = await h.mod.actions.run({ musicTracks: "A1-A4", dipDb: "-14db", downRamp: "0.6", upRamp: "0.6s" });
    assert.equal(r3.ok, true, r3.error);
  } finally { h.done(); }
});

test("Only the tracks I list reaches Level Dialogue: on unless unticked", async function () {
  var h = harness({});
  try {
    await h.mod.actions.run({ tracks: "A5-A16", check: "A18", musicTracks: "A1-A4" });
    assert.equal(h.calls[1].p.onlyListed, true);
    h.calls.length = 0;
    await h.mod.actions.run({ tracks: "A5-A16", check: "A18", musicTracks: "A1-A4", onlyListed: false, ame: false });
    assert.equal(h.calls[1].p.onlyListed, false); assert.equal(h.calls[1].p.ame, false);
  } finally { h.done(); }
});

test("the levelled copy cannot be brought back to the front: music not touched, and said so", async function () {
  var h = harness({ front: { ok: false, error: "Could not bring Ep 1 TOOLKIT COPY back to the front. Open it and run again." } });
  try {
    var r = await h.mod.actions.run({});
    assert.equal(r.ok, false);
    assert.match(r.error, /Dialogue levelled, but the music was not touched: Could not bring Ep 1 TOOLKIT COPY back to the front/);
    assert.equal(h.calls.filter(function (c) { return c.skill === "music-duck" && !c.p.jsxAction; }).length, 0);
  } finally { h.done(); }
});

test("progress: the estimate grows with the length levelled and the renders (no more 45 s for 20 minutes)", async function () {
  function first(o, params) {
    var h = harness(o);
    return h.mod.actions.run(params).then(function () {
      var p = h.progress.filter(function (x) { return x.eta && x.eta.state === "ok"; })[0];
      h.done(); return p.eta.raw;
    });
  }
  // 11.5 min In to Out, only the listed tracks (3 renders): about 30 + 8.5 x 34.5 s for levelling.
  var short = await first({ inOut: { a: 0, b: 690, set: true } }, { inOut: true });
  assert.ok(short > 300 && short < 420, short);
  // The same with two mixed tracks checked (3 + 2 + 3 renders): longer again.
  var mixed = await first({ inOut: { a: 0, b: 690, set: true } }, { inOut: true, onlyListed: false, check: "A18, A19" });
  assert.ok(mixed > short * 2, mixed + " vs " + short);
});

test("Dialogue peaks up to: handed to Level Dialogue; a value it cannot read, or over 0, stops before anything changes", async function () {
  var h = harness({});
  try {
    var r = await h.mod.actions.run({ peakMax: "0" });
    assert.equal(r.ok, true, r.error); assert.equal(h.calls[1].p.peakMax, "0");
    h.calls.length = 0;
    var r2 = await h.mod.actions.run({ peakMax: "loud" });
    assert.equal(r2.ok, false); assert.match(r2.error, /Dialogue peaks up to "loud" not understood.*Nothing was changed/);
    var r3 = await h.mod.actions.run({ peakMax: "2" });
    assert.equal(r3.ok, false); assert.match(r3.error, /Dialogue peaks up to "2" not understood \(-12 to 0\)/);
    assert.equal(h.calls.length, 0);
  } finally { h.done(); }
});

test("Gentle limiter, baseline 0, only listed, Media Encoder always on, shared boost off with no tick boxes (Lee, 14 Dec)", async function () {
  var h = harness({});
  try {
    await h.mod.actions.run({});
    var p = h.calls[1].p;
    assert.equal(p.limit, true); assert.equal(p.zeroBase, true); assert.equal(p.sharedBoost, false); // Volume first, no shared boost (Lee, 15 Dec 15:24) assert.equal(p.onlyListed, true); assert.equal(p.ame, true);
    h.calls.length = 0;
    await h.mod.actions.run({ limit: false });
    assert.equal(h.calls[1].p.limit, false);
  } finally { h.done(); }
});

test("one dialogue box: the tracks levelled are the tracks the music ducks under; a track in both boxes stops before anything changes", async function () {
  var h = harness({});
  try {
    var r = await h.mod.actions.run({ tracks: "A4-A9", musicTracks: "A1-A3" });
    assert.equal(r.ok, true, r.error);
    assert.equal(h.calls[1].p.tracks, "A4-A9"); assert.equal(h.calls[3].p.dialogueTracks, "A4-A9");
    h.calls.length = 0;
    var r0 = await h.mod.actions.run({});
    assert.equal(h.calls[1].p.tracks, "A5-A17"); assert.equal(h.calls[3].p.dialogueTracks, "A5-A17", "blank: A5-A17 for both");
    h.calls.length = 0;
    var r2 = await h.mod.actions.run({ tracks: "A3 A4", musicTracks: "A1-A3" });
    assert.equal(r2.ok, false); assert.match(r2.error, /A3 is in both the music and the dialogue tracks.*Nothing was changed/);
    assert.equal(h.calls.length, 0);
  } finally { h.done(); }
});

test("Duck music unticked (Lee, 14 Dec 19:16): only the dialogue is levelled, In to Out kept, music never called", async function () {
  var h = harness({ inOut: { a: 20, b: 60, set: true } });
  try {
    // Music boxes that would stop a ducking run (overlap, bad dip) don't matter when ducking is off.
    var r = await h.mod.actions.run({ duck: false, inOut: true, tracks: "A1-A17", musicTracks: "A1-A4", dipDb: "x" });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(h.calls.map(function (c) { return c.skill + "/" + c.action + (c.p.jsxAction ? ":" + c.p.jsxAction : ""); }),
      ["music-duck/run:range", "level-dialogue/run"]);
    assert.deepEqual(h.calls[1].p.range, { a: 20, b: 60, set: true }); assert.equal(h.calls[1].p.inOut, true);
    assert.match(r.summary, /^Dialogue: 3 clips levelled\.\nMusic: not touched \(Duck music unticked\)\./);
    var last = h.progress[h.progress.length - 1];
    assert.equal(last.event, "finished"); assert.equal(last.finished, last.total); assert.equal(last.total, 1); assert.equal(last.failed, 0);
    // A bad dialogue box still stops it.
    var r2 = await h.mod.actions.run({ duck: false, target: "-40" });
    assert.equal(r2.ok, false); assert.match(r2.error, /Dialogue target loudness/);
  } finally { h.done(); }
});

test("Level dialogue unticked (Lee, 14 Dec 23:54): only the music is ducked under the dialogue tracks, dialogue never called", async function () {
  var h = harness({ inOut: { a: 20, b: 60, set: true } });
  try {
    // Dialogue boxes that would stop a levelling run don't matter when levelling is off.
    var r = await h.mod.actions.run({ level: false, inOut: true, tracks: "A5-A16", musicTracks: "A1-A4", target: "x" });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(h.calls.map(function (c) { return c.skill + "/" + c.action + (c.p.jsxAction ? ":" + c.p.jsxAction : ""); }),
      ["music-duck/run:range", "music-duck/run"]);
    assert.equal(h.calls[1].p.dialogueTracks, "A5-A16"); assert.deepEqual(h.calls[1].p.range, { a: 20, b: 60, set: true });
    assert.match(r.summary, /^Dialogue: not touched \(Level dialogue unticked\)\.\nMusic: Ducked 2 of 2/);
    var last = h.progress[h.progress.length - 1];
    assert.equal(last.event, "finished"); assert.equal(last.finished, last.total); assert.equal(last.failed, 0);
    // Music box overlap still stops it; both unticked stops it.
    var r2 = await h.mod.actions.run({ level: false, tracks: "A1-A17", musicTracks: "A1-A4" });
    assert.equal(r2.ok, false); assert.match(r2.error, /both the music and the dialogue/);
    var r3 = await h.mod.actions.run({ level: false, duck: false });
    assert.equal(r3.ok, false); assert.match(r3.error, /nothing to do/);
  } finally { h.done(); }
});
