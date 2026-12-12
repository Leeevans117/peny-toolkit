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
      if (skill === "level-dialogue") return Promise.resolve(opts.dialogue || { ok: true, summary: "3 clips levelled.", details: { workFolder: "/d" } });
      ["copy", "scan", "nat", "gain", "keys", "report"].forEach(function (s) { p.onStep(s); });
      return Promise.resolve(opts.music || { ok: true, summary: "Ducked 2 of 2 music clip(s).", details: { workFolder: "/m" } });
    }
  });
  return { mod: mod, calls: calls, progress: progress, status: status, home: home, done: function () { os.homedir = real; } };
}

test("dialogue first, then music on the same copy, with one bar and one summary", async function () {
  var h = harness({});
  try {
    var r = await h.mod.actions.run({ tracks: "A5-A16", check: "A18", musicTracks: "A1-A4", dialogueTracks: "A5-A17", inOut: false });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(h.calls.map(function (c) { return c.skill; }), ["level-dialogue", "music-duck"]);
    assert.equal(h.calls[0].p.tracks, "A5-A16"); assert.equal(h.calls[0].p.check, "A18"); assert.equal(h.calls[0].p.inOut, false);
    assert.equal(h.calls[1].p.embedded, true, "Duck Music draws no bar of its own");
    assert.equal(h.calls[1].p.musicTracks, "A1-A4"); assert.equal(h.calls[1].p.dialogueTracks, "A5-A17");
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
    assert.deepEqual(h.calls[2].p.range, { a: 20, b: 60, set: true }); assert.equal(h.calls[2].p.inOut, true);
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
    assert.deepEqual(h.calls.map(function (c) { return c.skill; }), ["level-dialogue"]);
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
    var r = await h.mod.actions.run({ musicTracks: "A1-A", dialogueTracks: "A5-A17" });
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
    assert.equal(h.calls[0].p.onlyListed, true);
    h.calls.length = 0;
    await h.mod.actions.run({ tracks: "A5-A16", check: "A18", musicTracks: "A1-A4", onlyListed: false });
    assert.equal(h.calls[0].p.onlyListed, false);
  } finally { h.done(); }
});
