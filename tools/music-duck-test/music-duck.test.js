// Offline tests for Duck music under dialogue (skills/music-duck). No Premiere: plan.js on
// its own, then panel.js + premiere.jsx end to end against a fake Premiere (fake-premiere.js),
// with detect.py on real Ep 1 NAT footage (skipped when the NAS is not mounted).
//   node --test tools/music-duck-test/
var test = require("node:test"), assert = require("node:assert/strict");
var fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
var F = require("./fake-premiere");
var SKILL = path.join(F.ROOT, "skills", "music-duck");
var P = require(path.join(SKILL, "plan.js"));

// Real footage: Ep 1 NAT line Lee ducked for (Seoul, 0:08:59.4), and a camera clip.
var SPEECH = "/Volumes/ampdata/Peny/2026/Bike/FMD/How We Roll/Footage/Korea/SeoulRace/Rushes/Day1_280426/R5_280426/A_0031C006H260428_002344TG_CANON.MP4";
var HAVE_MEDIA = fs.existsSync(SPEECH);
var FFMPEG = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].filter(function (f) { return fs.existsSync(f); })[0];

function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= (tol || 0.02), (msg || "") + " " + a + " vs " + b); }

test("steps: deepest level wins where regions overlap, neighbours merge", function () {
  var st = P.steps([{ a: 0, b: 10, level: -11 }, { a: 4, b: 6, level: -18 }, { a: 10, b: 12, level: -11 }], -6);
  assert.deepEqual(st, [{ a: 0, b: 4, level: -11 }, { a: 4, b: 6, level: -18 }, { a: 6, b: 12, level: -11 }]);
});
test("gaps under 3 s stay down at the shallower level; 3 s and over come back up", function () {
  var st = P.fillGaps([{ a: 0, b: 2, level: -18 }, { a: 4.9, b: 6, level: -11 }, { a: 9, b: 10, level: -18 }], 3);
  assert.equal(st.length, 3);
  assert.deepEqual(st[1], { a: 2, b: 6, level: -11 });
  assert.deepEqual(st[2], { a: 9, b: 10, level: -18 }); // 6 -> 9 is 3 s: not filled
});
test("ramps: down over 1 s ending at speech, up over 1.5 s from 0.1 s after it", function () {
  var r = P.plan({ regions: [{ a: 20, b: 25, level: -18 }], music: [{ key: "m", start: 0, end: 60, gainDb: -6 }] });
  near(P.valueAt(r.curve, 18.9), -6); near(P.valueAt(r.curve, 19.5), -12, 0.1); near(P.valueAt(r.curve, 20), -18);
  near(P.valueAt(r.curve, 25.1), -18); near(P.valueAt(r.curve, 25.85), -12, 0.1); near(P.valueAt(r.curve, 26.6), -6);
  var k = r.clips[0].keys.map(function (x) { return [x.t, x.db]; });
  // Volume = total - gain (-6): 0 dB up, -12 dB down; keys at clip start, corners, clip end.
  assert.deepEqual(k[0], [0, 0]);
  assert.deepEqual(k[k.length - 1], [59.96, 0]);
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 19) < 0.02 && x[1] === 0; }), JSON.stringify(k));
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 20) < 0.02 && x[1] === -12; }), JSON.stringify(k));
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 25.1) < 0.02 && x[1] === -12; }), JSON.stringify(k));
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 26.6) < 0.02 && x[1] === 0; }), JSON.stringify(k));
  assert.equal(k.length, 6);
});
test("a lighter duck inside a deeper one never pulls the music up; ramps never fight", function () {
  var r = P.plan({ regions: [{ a: 10, b: 20, level: -18 }, { a: 12, b: 14, level: -11 }], music: [{ key: "m", start: 0, end: 40, gainDb: -6 }] });
  for (var t = 10; t <= 20.1; t += 0.05) assert.ok(P.valueAt(r.curve, t) <= -17.99, "at " + t);
  // The curve only ever moves one way between corners (no zigzag).
  for (var i = 2; i < r.curve.length; i++) assert.ok(r.curve[i][0] > r.curve[i - 1][0]);
});
test("music clip gain: Volume carries the difference to the -6 dB total; +15 dB is the ceiling", function () {
  var r = P.plan({ regions: [], music: [{ key: "a", start: 0, end: 10, gainDb: -10 }, { key: "b", start: 0, end: 10, gainDb: -30 }, { key: "c", start: 0, end: 10, gainDb: null }] });
  assert.equal(r.clips[0].static, 4); assert.equal(r.clips[0].ducked, false);
  assert.equal(r.clips[1].static, 15); assert.equal(r.clips[1].clamped, 2);
  assert.equal(r.clips[2].static, -6); assert.equal(r.clips[2].gainKnown, false);
});
test("eased ramps add S-curve keys between the same end points", function () {
  var a = P.plan({ regions: [{ a: 5, b: 6, level: -18 }], music: [{ key: "m", start: 0, end: 20, gainDb: -6 }] });
  var b = P.plan({ regions: [{ a: 5, b: 6, level: -18 }], music: [{ key: "m", start: 0, end: 20, gainDb: -6 }], ease: true });
  assert.equal(b.clips[0].keys.length, a.clips[0].keys.length + 8);
  near(P.valueAt(b.curve, 5), -18); near(P.valueAt(b.curve, 4), -6);
  near(P.valueAt(b.curve, 4.2), -6 - 12 * 0.104, 0.05); // smoothstep(0.2) = 0.104: slower start than a straight line
});
test("track roles: NAT found by name wherever it is, Commentator / IV lighter, others full", function () {
  var rl = P.roles([{ index: 0, name: "Audio 1" }, { index: 4, name: "Commentator 1" }, { index: 9, name: "Tahnee 1 (Home) " }, { index: 14, name: "Orbea IV " },
    { index: 15, name: "Dialogue" }, { index: 16, name: "NAT + Dialogue" }, { index: 17, name: "Audio 9" }], "A1-A4", "A5-A17");
  assert.deepEqual(rl.map(function (r) { return r.role + (r.light ? "/light" : ""); }), ["music", "dialogue/light", "dialogue", "dialogue/light", "dialogue", "nat", "null"]);
  assert.equal(P.isLight("Ivan"), false); assert.equal(P.isLight("DIVE cam"), false); assert.equal(P.isLight("IV Tony"), true);
});
test("regions: muted dialogue tracks and disabled clips are left out", function () {
  var scan = { clips: [{ track: 4, start: 1, end: 2, name: "a" }, { track: 5, start: 3, end: 4, name: "b" }, { track: 4, start: 5, end: 6, name: "c", disabled: true }, { track: 16, key: "16:1", start: 8, end: 12, name: "nat" }] };
  var rl = P.roles([{ index: 4, name: "Tony" }, { index: 5, name: "Chris", muted: true }, { index: 16, name: "NAT" }]);
  var r = P.regionsFrom(scan, rl, { "16:1": [[9, 10]] });
  assert.deepEqual(r.map(function (x) { return [x.a, x.b, x.level]; }), [[1, 2, -18], [9, 10, -18]]);
});

// ---- End to end against the fake Premiere ----
function noiseWav(file) {
  // 20 s of quiet hiss: no speech anywhere.
  var sr = 16000, n = sr * 20, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  var seed = 1;
  for (var i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; b.writeInt16LE(Math.round(((seed / 2147483648) - 0.5) * 600), 44 + i * 2); }
  fs.writeFileSync(file, b);
  return file;
}
function layout(tmp) {
  return [
    { name: "Audio 1", clips: [{ name: "music-a.wav", start: 0, end: 40, gain: -10 }, { name: "music-b.wav", start: 40, end: 80, gain: -6, keys: true }] },
    { name: "Audio 2", clips: [] }, { name: "Audio 3", clips: [] }, { name: "Audio 4", clips: [] },
    { name: "Commentator 1", clips: [{ name: "comm.wav", start: 5, end: 9 }] },
    { name: "Tony 1", clips: [{ name: "tony.wav", start: 50, end: 55 }] },
    { name: "Chris", muted: true, clips: [{ name: "chris.wav", start: 30, end: 35 }] },
    { name: "Audio 8", clips: [] }, { name: "Audio 9", clips: [] }, { name: "Audio 10", clips: [] }, { name: "Audio 11", clips: [] }, { name: "Audio 12", clips: [] },
    { name: "Audio 13", clips: [] }, { name: "Audio 14", clips: [] }, { name: "Audio 15", clips: [] }, { name: "Audio 16", clips: [] },
    { name: "NAT + Dialogue", clips: [
      { name: "speech.MP4", start: 20, end: 21.48, "in": 13.28, gain: 16, media: SPEECH },
      { name: "hiss.wav", start: 60, end: 70, "in": 2, gain: 0, media: noiseWav(path.join(tmp, "hiss.wav")) }] }];
}
var REAL_HOME = os.homedir();
function panelWith(h, home) {
  // A throwaway HOME keeps the report and ETA history out of Lee's; the user-site numpy
  // stays findable.
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var statuses = [], progress = [];
  var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function (s) { statuses.push(s); }, progress: function (p) { progress.push(p); }, log: function () {} });
  return { mod: mod, statuses: statuses, progress: progress };
}

test("end to end: copy made, original untouched, music keyed on the copy, QE gain write ignored -> Volume path", { skip: !HAVE_MEDIA || !FFMPEG ? "Ep 1 footage or ffmpeg not here" : false }, async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck é "));
  var h = F.load({ name: "Ep 1", layout: layout(tmp) });
  // music-b had Lee's own keyframes on it.
  var mb = h.P.main.audioTracks[0].clips[1];
  mb._level.setKeys([[41, 0.1], [45, 0.02]]);
  h.P.mutations.length = 0;
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({});
  assert.equal(r.ok, true, r.error);
  var copy = h.P.project.activeSequence;
  assert.equal(copy.name, "Ep 1 TOOLKIT COPY");
  assert.notEqual(copy, h.P.main);
  // Original: nothing touched (every change is on the copy's clips; names repeat, so check objects).
  assert.equal(h.P.main.audioTracks[0].clips[0]._level._tv, false);
  assert.deepEqual(mb._level._keys.map(function (k) { return k.t; }), [41, 45]);
  assert.equal(h.P.main.audioTracks[0].clips[0]._gain, -10);
  assert.ok(!h.P.mutations.some(function (m) { return m === "SAVE"; }));
  // Gain: QE write tried once, ignored, so Volume carries it.
  assert.equal(h.P.mutations.filter(function (m) { return /^staticClipGain/.test(m); }).length, 1);
  assert.equal(r.details.gainPaths.volume, 1); // music-a (-10 dB)
  assert.equal(r.details.gainPaths.gain, 1);   // music-b was already -6 dB: nothing to write
  assert.equal(r.details.gain.writes, false);
  // NAT: speech in the real clip, none in the hiss.
  assert.ok(r.details.natRegions >= 1);
  var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
  var hiss = rep.nat.clips.filter(function (c) { return /^16:/.test(c.id) && c.regions.length && c.regions[0][0] >= 59; });
  assert.equal(hiss.length, 0, JSON.stringify(rep.nat.clips));
  // Regions: commentator 5-9 at -11, NAT speech ~20-21.4 at -18, Tony 50-55 at -18; muted Chris left out.
  var levels = rep.stretches.map(function (s) { return s.level; });
  assert.deepEqual(levels, [-11, -18, -18]);
  assert.ok(!rep.regions.some(function (x) { return /chris/.test(x.why); }));
  // The copy's music-a (gain -10): Volume keys = total + 10, i.e. +4 up, -1 under the commentator, -8 under NAT.
  var ca = copy.audioTracks[0].clips[0]._level, vals = ca._keys.map(function (k) { return Math.round((20 * Math.log10(k.v) + 15) * 100) / 100; });
  assert.equal(ca._tv, true);
  assert.equal(vals[0], 4); assert.ok(vals.indexOf(-1) >= 0, vals); assert.ok(vals.indexOf(-8) >= 0, vals); assert.equal(vals[vals.length - 1], 4);
  // music-b's old keys are gone; its new ones are relative to its in point (0) and start (40).
  var cb = copy.audioTracks[0].clips[1]._level;
  assert.ok(!cb._keys.some(function (k) { return k.v === 0.1 || k.v === 0.02; }), JSON.stringify(cb._keys));
  assert.ok(h.P.mutations.indexOf("timeVarying music-b.wav false") >= 0);
  console.log("summary: " + r.summary);
  assert.ok(cb._keys.some(function (k) { return Math.abs(k.t - (50 - 40)) < 0.02; }), JSON.stringify(cb._keys)); // ducked by Tony at 50 s
  // Progress bar ran through every step and finished.
  var last = p.progress[p.progress.length - 1];
  assert.equal(last.finished, last.total);
  // Report files outside /tmp.
  assert.ok(r.details.workFolder.indexOf(path.join(tmp, "PenyToolkit-scratch", "music-duck")) === 0);
  assert.ok(fs.existsSync(path.join(r.details.workFolder, "clips.csv")));
});

test("end to end: when QE does take the gain write, clips go to -6 dB and Volume is 0 dB up", { skip: !HAVE_MEDIA || !FFMPEG ? "Ep 1 footage or ffmpeg not here" : false }, async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck "));
  var h = F.load({ name: "Ep 1", layout: layout(tmp), gainWrites: true });
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({});
  assert.equal(r.ok, true, r.error);
  var copy = h.P.project.activeSequence;
  assert.equal(copy.audioTracks[0].clips[0]._gain, -6);
  assert.equal(r.details.gainPaths.gain, 2);
  var vals = copy.audioTracks[0].clips[0]._level._keys.map(function (k) { return Math.round((20 * Math.log10(k.v) + 15) * 100) / 100; });
  assert.equal(vals[0], 0); assert.ok(vals.indexOf(-5) >= 0, vals); assert.ok(vals.indexOf(-12) >= 0, vals);
  assert.equal(h.P.main.audioTracks[0].clips[0]._gain, -10);
});

test("stops without changes when the copy is not active", async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck "));
  var h = F.load({ name: "Ep 1", layout: [{ name: "Audio 1", clips: [{ name: "m.wav", start: 0, end: 5 }] }] });
  h.P.project.openSequence = function () { return false; };
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({});
  assert.equal(r.ok, false);
  assert.match(r.error, /not the active sequence/);
  assert.ok(!h.P.mutations.some(function (m) { return /setValue|addKey|staticClipGain|timeVarying/.test(m); }), h.P.mutations.join(", "));
});

test("premiere.jsx is ExtendScript-safe (ES3: no let/const/arrows/templates/JSON, no ES5 array or string methods)", function () {
  var src = fs.readFileSync(path.join(SKILL, "premiere.jsx"), "utf-8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "").replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, "\"\"");
  var bad = [];
  src.split("\n").forEach(function (line, i) {
    if (/\b(let|const)\s+[A-Za-z_$]/.test(line) || /=>/.test(line) || /`/.test(line) || /\bJSON\./.test(line) ||
      /\.(forEach|map|filter|reduce|some|every|indexOf|lastIndexOf|trim)\s*\(/.test(line) || /\bObject\.(keys|create|defineProperty)\b/.test(line) ||
      /,\s*[}\]]/.test(line) || /\.(in|static|class|default|delete|new)\b/.test(line))
      bad.push((i + 1) + ": " + line.trim());
  });
  assert.deepEqual(bad, []);
  // It must also parse as a script.
  new (require("vm").Script)(fs.readFileSync(path.join(SKILL, "premiere.jsx"), "utf-8"));
});
