// Level Dialogue end to end against a fake Premiere whose renders play the clips through clip
// gain, Amplify and Volume (fake-premiere.js), with the real analyse.py and ffmpeg, on real Ep 1
// interview lines. Covers speech levelling (each clip's speech to -20 LUFS, quiet phrases raised
// with a few Volume keys, never in pauses), the boost for clips too quiet for Volume's +15 dB
// (Amplify added, a re-run that moves the same Amplify, a clip past the +24 dB cap keeping its
// marker, Lee's own Amplify left alone, Lee raising Audio Gain after a boost), and a clip of
// hiss left as it was with a "check" marker.
//   node --test tools/level-dialogue-test/level-dialogue.test.js
var test = require("node:test"), assert = require("node:assert/strict");
var fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
var F = require("./fake-premiere");
var SKILL = path.join(F.ROOT, "skills", "level-dialogue");
var FFMPEG = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].filter(fs.existsSync)[0];
var REAL_HOME = os.homedir();
// The panel's work folder for these tests (its start-of-run clean-up must never reach the real one).
var WORK = fs.mkdtempSync(path.join(os.tmpdir(), "ld-work-")); process.env.PENY_LEVEL_DIALOGUE_WORK = WORK;
// Real quiet interview lines from Ep 1 (Lee gave them +12.8 / +9 dB clip gain by hand; here at 0).
var LAURA = ["/Volumes/ampdata/Peny/2026/Bike/FMD/How We Roll/Footage/Korea/SeoulRace/Rushes/Day6_030426/AudioMic_030426/Day6_030426_00085_Laura_IVSeoulWireless_PRO.wav", 3058.52, 2.04];
var CHRIS = ["/Volumes/ampdata/Peny/2026/Bike/FMD/How We Roll/Footage/Korea/SeoulRace/Rushes/Day2_290426 /WirlessMic_290426/00068_Chris_IV_Wireless_PRO.wav", 411.64, 6.48];
// Chris's longest Ep 1 answer (16.8 s, phrases at different levels) and two of Tony's.
var CHRIS_LONG = [CHRIS[0], 1747.8, 16.84];
var TONY_DIR = "/Volumes/ampdata/Peny/2026/Bike/FMD/How We Roll/Footage/Korea/SeoulRace/Rushes/Day2_290426 /WirlessMic_290426/00067_TONY_IVSEOUL_Wireless_PRO.wav";
var TONY_A = [TONY_DIR, 241.48, 7.48], TONY_B = [TONY_DIR, 296.92, 7.88];
var HAVE = FFMPEG && [LAURA, CHRIS, TONY_A].every(function (f) { return fs.existsSync(f[0]); });

function decode(f) {
  var raw = cp.execFileSync(FFMPEG, ["-v", "error", "-ss", String(f[1]), "-t", String(f[2]), "-i", f[0], "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
  return new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4).slice();
}
function scale(x, dB) { var g = Math.pow(10, dB / 20), y = new Float32Array(x.length); for (var i = 0; i < x.length; i++) y[i] = x[i] * g; return y; }
// Hiss: white noise at about `db` dBFS rms, no speech in it.
function hiss(sec, db) {
  var n = Math.round(sec * F.SR), x = new Float32Array(n), a = Math.pow(10, db / 20) * 1.73, s = 11;
  for (var i = 0; i < n; i++) { s = (s * 1103515245 + 12345) % 2147483648; x[i] = (s / 2147483648 - 0.5) * 2 * a; }
  return x;
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= (tol || 0.02), (msg || "") + " " + a + " vs " + b); }
function db(v) { return Math.round((20 * Math.log10(v) + 15) * 100) / 100; }
function layout() {
  var tracks = [];
  for (var t = 0; t < 4; t++) tracks.push({ name: "Audio " + (t + 1), clips: [] });
  tracks.push({ name: "Laura", clips: [{ name: "laura.wav", start: 1, source: decode(LAURA) }] });                     // A5: quiet line, raw
  tracks.push({ name: "Chris", clips: [{ name: "chris.wav", start: 5, source: decode(CHRIS_LONG) }] });                // A6: long answer, raw
  tracks.push({ name: "Tony", clips: [{ name: "tony.wav", start: 24, source: scale(decode(TONY_A), 9) }] });          // A7: needs a few dB
  tracks.push({ name: "Whisper", clips: [{ name: "whisper.wav", start: 33, source: scale(decode(LAURA), -26) }] });   // A8: past the cap
  tracks.push({ name: "Own amp", clips: [{ name: "own.wav", start: 37, source: decode(TONY_B), amplify: [6] }] });    // A9: Lee's Amplify +6
  tracks.push({ name: "Hiss", clips: [{ name: "hiss.wav", start: 47, source: hiss(4, -40) }] });                     // A10: no speech
  return tracks;
}
function volTop(c) { return db(c._level._tv ? Math.max.apply(null, c._level._keys.map(function (k) { return k.v; })) : c._level._value); }
function clipOn(seq, t) { return seq.audioTracks[t].clips[0]; }
async function run(h, action) {
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
  return mod.actions[action || "run"]({ tracks: "A5-A10", target: -20, zeroBase: false, sharedBoost: false });
}

function hlBoost(c) { return c._hl().map(function (h) { return h.boost; }); }
// Lee, 14 Dec 2026 19:26: in his Ep 3 renders our Amplify boosts did nothing, so the quietest
// lines stayed quiet. The fake now plays Amplify as doing nothing (deadAmplify) and the boost past
// Volume's +15 dB is our Hard Limiter's Input Boost (Maximum Amplitude at the -1 dBFS ceiling).
test("speech levelled to -20 LUFS with few keys; boost past +15 dB with Hard Limiter Input Boost; re-run without stacking; Lee's gain raised afterwards", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home; // keeps the boost file out of Lee's own
  var T = [4, 5, 6, 7, 8, 9];
  try {
    var h = F.load({ name: "Ep 1", layout: layout(), deadAmplify: true });
    var r = await run(h);
    assert.equal(r.ok, true, r.error);
    console.log("run 1: " + r.summary);
    var copy = h.P.project.activeSequence, orig = h.P.main;
    assert.equal(copy.name, "Ep 1 TOOLKIT COPY");
    // Original untouched.
    T.forEach(function (t) { assert.equal(db(clipOn(orig, t)._level._value), 0); assert.equal(clipOn(orig, t)._level._tv, false); assert.deepEqual(clipOn(orig, t)._hl(), []); });
    assert.deepEqual(clipOn(orig, 8)._ampDb(), [6]);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    var hl1 = {}, keys1 = {};
    T.forEach(function (t) {
      var c = clipOn(copy, t); hl1[t] = hlBoost(c); keys1[t] = c._level._keys.map(function (k) { return [Math.round(k.t * 100) / 100, db(k.v)]; });
      var pl = rep.levelled.filter(function (x) { return x.track === t; })[0];
      console.log("  A" + (t + 1) + " Volume top " + volTop(c) + " Hard Limiter " + JSON.stringify(c._hl()) + " keys " + JSON.stringify(keys1[t]) +
        (pl ? " speech " + pl.loudness + " LUFS, " + pl.phrases + " phrase value(s)" : ""));
    });
    // No Amplify of ours anywhere.
    T.forEach(function (t) { assert.deepEqual(clipOn(copy, t)._ampDb(), t === 8 ? [6] : [], "A" + (t + 1) + " Amplify"); });
    // Laura: Volume +15, one Hard Limiter (Input Boost > 10 dB, Maximum Amplitude -1, not bypassed), last in her effects.
    var lh = clipOn(copy, 4)._hl();
    assert.equal(lh.length, 1); assert.ok(lh[0].boost > 10, JSON.stringify(lh)); assert.equal(lh[0].max, -1); assert.equal(lh[0].bypass, false);
    assert.equal(volTop(clipOn(copy, 4)), 15);
    assert.equal(copy.audioTracks[4].clips[0].components[copy.audioTracks[4].clips[0].components.numItems - 1].displayName, "Hard Limiter");
    // Chris's long answer: quiet phrases raised with a few keys (two per change), Volume <= +15.
    assert.ok(keys1[5].length >= 2 && keys1[5].length <= 12, JSON.stringify(keys1[5]));
    assert.ok(keys1[5].every(function (k) { return k[1] <= 15.001; }));
    // Tony: no Hard Limiter. Whisper: capped at +24 and still marked. Own amp: Lee's Amplify +6 untouched.
    assert.deepEqual(hl1[6], []);
    assert.deepEqual(hl1[7], [40]);
    assert.deepEqual(clipOn(copy, 8)._ampDb(), [6]);
    // Hiss: left exactly as it was, marked for a listen.
    assert.equal(volTop(clipOn(copy, 9)), 0); assert.equal(clipOn(copy, 9)._level._tv, false); assert.deepEqual(clipOn(copy, 9)._hl(), []);
    var marks = copy._markers.map(function (m) { return m.name + " " + m.comments; }).sort();
    assert.equal(marks.length, 2, marks.join("\n"));
    assert.match(marks[0], /^Level Dialogue: check A10 .*no clear speech found; left as it was/);
    assert.match(marks[1], /^Level Dialogue: needs gain A8 .*boosted \+40 dB and still too quiet/);
    assert.ok(rep.boosted.every(function (b) { return /^boosted \+\d/.test(b.note); }));
    assert.match(r.summary, /boosted past \+15 dB with Hard Limiter Input Boost/);
    // Every levelled clip's speech within 1.5 dB of -20 LUFS in the fake's render (bar the whisper).
    assert.deepEqual(rep.outside.filter(function (c) { return c.track !== 7; }), []);
    assert.deepEqual(rep.clipping.map(function (c) { return "A" + (c.track + 1) + " " + c.peak; }), []);

    // Re-run on the copy: same Hard Limiter moved (no new one), values about the same, no new keys.
    var adds = h.P.mutations.filter(function (m) { return /addAudioEffect/.test(m); }).length;
    var r2 = await run(h);
    assert.equal(r2.ok, true, r2.error);
    console.log("run 2: " + r2.summary);
    assert.equal(h.P.mutations.filter(function (m) { return /addAudioEffect/.test(m); }).length, adds, "a re-run added an effect");
    [4, 7].forEach(function (t) { var a = hlBoost(clipOn(copy, t)); assert.equal(a.length, 1); assert.ok(Math.abs(a[0] - hl1[t][0]) < 0.6, "A" + (t + 1) + " " + a + " vs " + hl1[t]); });
    assert.deepEqual(clipOn(copy, 8)._ampDb(), [6]);
    T.forEach(function (t) {
      var k = clipOn(copy, t)._level._keys;
      assert.equal(k.length, keys1[t].length, "A" + (t + 1) + " key count changed");
      k.forEach(function (x, i) { assert.ok(Math.abs(db(x.v) - keys1[t][i][1]) < 1.01, "A" + (t + 1) + " key " + i + " moved " + db(x.v) + " vs " + keys1[t][i][1]); });
    });
    assert.equal(copy._markers.length, 2);

    // Lee raises Laura's Audio Gain by 12 dB on the copy: the boost comes down by about 12.
    clipOn(copy, 4)._gain = 12;
    var r3 = await run(h);
    assert.equal(r3.ok, true, r3.error);
    var a3 = hlBoost(clipOn(copy, 4));
    console.log("after +12 dB Audio Gain: Laura Input Boost " + a3 + " (was " + hl1[4] + ")");
    assert.equal(a3.length, 1); assert.ok(Math.abs(a3[0] - (hl1[4][0] - 12)) < 0.6, a3);
    assert.ok(!h.P.mutations.some(function (m) { return m === "SAVE"; }));
  } finally { process.env.HOME = REAL_HOME; }
});

// Lee, 14 Dec 2026 22:05: "noticeable dips and large raises... the cut point and the clip is suddenly
// quiet". Five lines cut together on one track at very different levels: each lands within 1 dB of
// the target (so no jump at a cut), and no clip's own keys swing more than 8 dB (+-4 a phrase).
test("lines cut together at different levels: all within 1 dB of -20, no cut jump over 2 dB, keys swing 8 dB at most", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 400000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue cuts "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    var srcs = [scale(decode(TONY_A), 6), decode(CHRIS_LONG), scale(decode(TONY_B), -6), decode(LAURA), scale(decode(TONY_A), -3)], at = 1, cl = [];
    srcs.forEach(function (x, k) { cl.push({ name: "line" + k + ".wav", start: at, source: x }); at += x.length / F.SR; });
    t.push({ name: "IV", clips: cl });
    var h = F.load({ name: "Ep 1", layout: t, deadAmplify: true });
    var r = await run(h);
    assert.equal(r.ok, true, r.error);
    var copy = h.P.project.activeSequence;
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    // Final speech loudness of each line, measured in one render of the copy.
    var wav = path.join(home, "cuts.wav");
    await h.evalSkill({ action: "render", tracks: [4], path: wav, range: null });
    var tr = copy.audioTracks[4].clips, got = [];
    for (var j = 0; j < tr.numItems; j++) got.push({ a: tr[j].start.seconds, b: tr[j].end.seconds, track: 4, id: String(j) });
    var m = JSON.parse(cp.execFileSync("python3", [path.join(SKILL, "analyse.py")], { input: JSON.stringify({ mode: "check", wav: wav, ffmpeg: FFMPEG, clips: got }) }).toString());
    var L = m.map(function (c) { return c.loudness; });
    console.log("cut lines: " + JSON.stringify(L) + " | " + r.summary);
    L.forEach(function (x, k) { assert.ok(Math.abs(x + 20) <= 1.05 || m[k].peak > -1.6, "line " + k + " " + x + " LUFS, peak " + m[k].peak); });
    for (var k = 1; k < L.length; k++) assert.ok(Math.abs(L[k] - L[k - 1]) <= 2.05 || m[k].peak > -1.6 || m[k - 1].peak > -1.6, "jump at cut " + k + ": " + L[k - 1] + " -> " + L[k]);
    for (var q = 0; q < tr.numItems; q++) {
      var ks = tr[q]._level._keys.map(function (x) { return db(x.v); });
      if (ks.length) assert.ok(Math.max.apply(null, ks) - Math.min.apply(null, ks) <= 8.05, "line " + q + " keys swing " + JSON.stringify(ks));
    }
    assert.deepEqual(rep.outside, []);
    // Lee, 22:57 ("room tone will jump way up and make a pumping sound"): keys hold through pauses,
    // move at most 3 dB at a time and no faster than 3 dB/s; no clip's room tone pumps over 3 dB.
    for (var z = 0; z < tr.numItems; z++) {
      var kk = tr[z]._level._keys.map(function (x) { return [x.t, db(x.v)]; });
      for (var y = 1; y < kk.length; y++) {
        var dv = Math.abs(kk[y][1] - kk[y - 1][1]), dt = kk[y][0] - kk[y - 1][0];
        assert.ok(dv <= 3.05, "line " + z + " step " + dv + " dB " + JSON.stringify(kk));
        if (dv > 0.05) assert.ok(dv / dt <= 3.1, "line " + z + " ramp " + (dv / dt).toFixed(1) + " dB/s " + JSON.stringify(kk));
      }
    }
    assert.deepEqual((rep.pumping || []).map(function (c) { return c.a + " " + c.pump; }), []);
    console.log("pump per line: " + JSON.stringify(rep.levelled.map(function (c) { return [c.a, (c.keys || []).length]; })));
  } finally { process.env.HOME = REAL_HOME; }
});

// Lee, 14 Dec 2026 22:47 ("level discrepancy... fix this"), at -14: lines with loud words stayed at
// -18..-20 under a -1 dBFS ceiling. The gentle limiter (default on, 4 dB at most) brings them up.
test("at -14 with the gentle limiter (default on): lines cut together match within 2 dB, peaks -1", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 400000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue gentle "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    var srcs = [decode(TONY_A), decode(CHRIS_LONG), scale(decode(TONY_B), -6), decode(LAURA)], at = 1, cl = [];
    srcs.forEach(function (x, k) { cl.push({ name: "g" + k + ".wav", start: at, source: x }); at += x.length / F.SR; });
    t.push({ name: "IV", clips: cl });
    var h = F.load({ name: "Ep 1", layout: t, deadAmplify: true });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5", target: -14, gentleLimit: true, ame: false });
    assert.equal(r.ok, true, r.error);
    var copy = h.P.project.activeSequence, tr = copy.audioTracks[4].clips, got = [];
    var wav = path.join(home, "g.wav");
    await h.evalSkill({ action: "render", tracks: [4], path: wav, range: null });
    for (var j = 0; j < tr.numItems; j++) got.push({ a: tr[j].start.seconds, b: tr[j].end.seconds, track: 4, id: String(j) });
    var m = JSON.parse(cp.execFileSync("python3", [path.join(SKILL, "analyse.py")], { input: JSON.stringify({ mode: "check", wav: wav, ffmpeg: FFMPEG, clips: got }) }).toString());
    var L = m.map(function (c) { return c.loudness; });
    console.log("gentle -14: " + JSON.stringify(L) + " peaks " + JSON.stringify(m.map(function (c) { return c.peak; })) + " limiters " + JSON.stringify([0, 1, 2, 3].map(function (q) { return tr[q]._hl(); })));
    L.forEach(function (x, k) { assert.ok(Math.abs(x + 14) <= 1.6, "line " + k + " " + x); });
    for (var k = 1; k < L.length; k++) assert.ok(Math.abs(L[k] - L[k - 1]) <= 2.05, "jump at cut " + k + ": " + L[k - 1] + " -> " + L[k]);
    m.forEach(function (c, k) { assert.ok(c.peak <= -0.9, "line " + k + " peak " + c.peak); });
    for (var q = 0; q < tr.numItems; q++) tr[q]._hl().forEach(function (x) { assert.equal(x.max, -1); });
  } finally { process.env.HOME = REAL_HOME; }
});

// A copy levelled before this change has an Amplify of ours (which did nothing in Lee's renders):
// the re-run sets it to 0 dB and boosts with the Hard Limiter instead, so the line reaches target.
test("old Amplify of ours from an earlier run: set to 0 dB, the Hard Limiter boosts instead and the line reaches -20", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue oldamp "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    t.push({ name: "Laura", clips: [{ name: "laura.wav", start: 1, source: decode(LAURA), amplify: [11] }] });
    var h = F.load({ name: "Ep 1 TOOLKIT COPY", layout: t, deadAmplify: true });
    var seq = h.P.main, c = clipOn(seq, 4);
    fs.mkdirSync(path.join(home, ".peny-toolkit"), { recursive: true });
    var b = {}; b[String(seq.sequenceID) + ":4:" + String(c.start.ticks)] = 0;
    fs.writeFileSync(path.join(home, ".peny-toolkit", "level-dialogue-boosts.json"), JSON.stringify(b));
    var r = await run(h);
    assert.equal(r.ok, true, r.error);
    console.log("old amp: " + r.summary + " | Amplify " + JSON.stringify(c._ampDb()) + " HL " + JSON.stringify(c._hl()));
    assert.deepEqual(c._ampDb(), [0], "our old Amplify back to 0 dB");
    assert.equal(c._hl().length, 1); assert.ok(c._hl()[0].boost > 10);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    assert.deepEqual(rep.outside, [], JSON.stringify(rep.outside));
  } finally { process.env.HOME = REAL_HOME; }
});

// In to Out only (Lee, 12 Dec): In 12 s, Out 34 s on a sequence that already is a TOOLKIT COPY.
test("In to Out only: clips outside untouched, clips crossing In/Out changed only inside, our markers outside kept, In/Out put back", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue io "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var tracks = [];
    for (var t = 0; t < 4; t++) tracks.push({ name: "Audio " + (t + 1), clips: [] });
    tracks.push({ name: "Laura", clips: [{ name: "laura.wav", start: 1, source: decode(LAURA) }] });                   // A5: 1-3 s, before In
    tracks.push({ name: "Chris", clips: [{ name: "chris.wav", start: 5, source: decode(CHRIS_LONG) }] });              // A6: 5-21.8 s, crosses In
    tracks.push({ name: "Tony", clips: [{ name: "tony.wav", start: 22, source: scale(decode(TONY_A), 9) }] });        // A7: 22-29.5 s, inside
    tracks.push({ name: "Tony B", clips: [{ name: "tonyb.wav", start: 30, source: decode(TONY_B), volume: -4 }] });  // A8: 30-37.9 s, crosses Out
    tracks.push({ name: "Hiss", clips: [{ name: "hiss.wav", start: 40, source: hiss(4, -40) }] });                    // A9: after Out
    var h = F.load({ name: "Ep 1 TOOLKIT COPY", layout: tracks, inOut: [12, 34] });
    var seq = h.P.main;
    var old = seq.markers.createMarker(41); old.name = "Level Dialogue: check"; old.comments = "from an earlier run";
    h.P.mutations.length = 0;
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5-A9", inOut: true, target: -20 });
    assert.equal(r.ok, true, r.error);
    console.log("In to Out: " + r.summary);
    assert.equal(h.P.project.activeSequence, seq, "no second copy");
    assert.deepEqual(r.details.range, { a: 12, b: 34 });
    // Outside: Laura and the hiss untouched, the old marker kept.
    assert.ok(!h.P.mutations.some(function (m) { return /^(laura|hiss)\.wav/.test(m); }), h.P.mutations.join(", "));
    assert.ok(seq._markers.indexOf(old) >= 0);
    // Chris crosses In: up to 7 s into the clip (12 s) exactly 0 dB as before; changed inside.
    var ch = clipOn(seq, 5)._level, rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    for (var x = 0; x <= 7; x += 0.5) assert.equal(db(ch.getValueAtTime({ seconds: x })), 0, "Chris at " + x);
    var lc = rep.levelled.filter(function (c) { return c.track === 5; })[0];
    assert.ok(lc && lc.edge && Math.abs(lc.a - 12) < 1e-6, JSON.stringify(lc));
    assert.ok(ch._tv && ch._keys.some(function (k) { return k.t > 7.6 && Math.abs(db(k.v)) > 0.5; }), JSON.stringify(ch._keys));
    // Tony B crosses Out: from 4 s into the clip (34 s) on exactly -4 dB as before.
    var tb = clipOn(seq, 7)._level;
    for (var y = 4; y <= 7.8; y += 0.4) assert.equal(db(tb.getValueAtTime({ seconds: y })), -4, "Tony B at " + y);
    // No Amplify on clips crossing an edge (it would change them outside the range).
    assert.deepEqual(clipOn(seq, 5)._ampDb(), []); assert.deepEqual(clipOn(seq, 7)._ampDb(), []);
    // Inside: Tony levelled as a whole clip.
    assert.ok(rep.levelled.some(function (c) { return c.track === 6 && !c.edge; }));
    // Renders were In to Out only, and Lee's In/Out are back.
    assert.equal(Number(seq._in) / F.TPS, 12); assert.equal(Number(seq._out) / F.TPS, 34);
    assert.ok(h.P.mutations.indexOf("setInPoint " + Math.round(12 * F.TPS)) >= 0);
    // No In/Out marked: stops before anything changes.
    var h2 = F.load({ name: "Ep 1", layout: tracks });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod2 = require(path.join(SKILL, "panel.js"))({ evalSkill: h2.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r2 = await mod2.actions.run({ tracks: "A5-A9", inOut: true });
    assert.equal(r2.ok, false); assert.match(r2.error, /no In or Out point is marked/);
    assert.deepEqual(h2.P.mutations, []);
  } finally { process.env.HOME = REAL_HOME; }
});

// Lee, 12 Dec 20:51: "I specify which tracks I want doing and a toggle to say ignore all other
// tracks". A6 is a mixed track holding a real line: ignored with the toggle on (no render of it,
// nothing on it changed), speech-checked and levelled with it off, as before.
test("Only the tracks I list: mixed tracks not rendered or changed when on; checked as before when off", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue only "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    function go(only) {
      var tracks = [];
      for (var t = 0; t < 4; t++) tracks.push({ name: "Audio " + (t + 1), clips: [] });
      tracks.push({ name: "Tony", clips: [{ name: "tony.wav", start: 1, source: scale(decode(TONY_A), 3) }] });   // A5: listed (at +9 its peaks hold it under -14)
      tracks.push({ name: "Mixed", clips: [{ name: "mixed.wav", start: 12, source: decode(LAURA) }] });           // A6: mixed
      var h = F.load({ name: "Ep 1 TOOLKIT COPY", layout: tracks });
      var renders = [];
      var ev = function (p) { if (p.action === "render") renders.push(p.tracks.join(",")); return h.evalSkill(p); };
      h.P.mutations.length = 0;
      delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
      var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: ev, skillDir: SKILL, status: function () {}, log: function () {} });
      return mod.actions.run({ tracks: "A5", check: "A6", onlyListed: only }).then(function (r) { return { r: r, h: h, renders: renders }; });
    }
    var on = await go(true);
    assert.equal(on.r.ok, true, on.r.error);
    assert.ok(on.renders.every(function (x) { return x === "4"; }), on.renders.join(" | "));
    assert.ok(!on.h.P.mutations.some(function (m) { return /^mixed\.wav/.test(m); }), on.h.P.mutations.join(", "));
    assert.ok(on.h.P.mutations.some(function (m) { return /^tony\.wav/.test(m); }), "the listed track was levelled");
    assert.match(on.r.summary, /only A5 done, all other tracks ignored/);
    // Default target since 12 Dec: -16 LUFS, Tony's line within 1.5 dB of it.
    assert.match(on.r.summary, / 0 more than 1\.5 dB off -16 LUFS speech/);
    var off = await go(false);
    assert.equal(off.r.ok, true, off.r.error);
    assert.ok(off.renders.indexOf("5") >= 0, off.renders.join(" | "));
    assert.ok(off.h.P.mutations.some(function (m) { return /^mixed\.wav/.test(m); }), "off: the mixed line is levelled as before");
    assert.doesNotMatch(off.r.summary, /all other tracks ignored/);
  } finally { process.env.HOME = REAL_HOME; }
});

test("Media Encoder renders: Premiere free, the run stays on its copy while Lee works in another sequence; mutes and In/Out put back", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue ame "));
  process.env.HOME = home;
  try {
    function go(mode, switchAway) {
      var tracks = [];
      for (var t = 0; t < 4; t++) tracks.push({ name: "Audio " + (t + 1), clips: [] });
      tracks.push({ name: "Tony", clips: [{ name: "tony.wav", start: 1, source: decode(TONY_A) }] });
      tracks.push({ name: "Music", muted: true, clips: [{ name: "mus.wav", start: 1, source: scale(decode(LAURA), -6) }] });
      var switched = 0;
      var h = F.load({ name: "Ep 1", layout: tracks, inOut: [0.5, 8], encoder: { mode: mode, onQueue: function (s, project) {
        // Lee opens the original while Media Encoder renders.
        if (switchAway) { project.activeSequence = project.sequences[0]; switched++; }
      } } });
      var statuses = [];
      delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
      var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function (x) { statuses.push(x); }, log: function () {} });
      return mod.actions.run({ tracks: "A5", onlyListed: true, zeroBase: false }).then(function (r) { return { r: r, h: h, switched: function () { return switched; }, statuses: statuses }; });
    }
    // An old run's render left behind (a stopped run): cleared at the start; its report stays.
    var old = path.join(WORK, "2026-01-01T00-00-00-000Z"); fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "dialogue-before.wav"), "x"); fs.writeFileSync(path.join(old, "report.json"), "{}");

    var a = await go("ok", true);
    assert.equal(a.r.ok, true, a.r.error);
    assert.ok(a.switched() >= 2, "Lee switched away at every render (before and after, and final if any)");
    var m = a.h.P.mutations;
    assert.ok(!m.some(function (x) { return /^render /.test(x); }), "nothing rendered in Premiere: " + m.join(", "));
    var n = m.filter(function (x) { return /^ame render /.test(x); }).length;
    assert.equal(n, a.switched(), m.join(", "));
    assert.ok(a.r.summary.indexOf(" " + n + " of " + n + " renders in Media Encoder. Nothing saved.") > 0, a.r.summary);
    var seqs = a.h.P.project.sequences, orig = seqs[0], copy = seqs[1];
    assert.match(copy.name, /TOOLKIT COPY/);
    assert.notEqual(volTop(clipOn(copy, 4)), 0, "the copy was levelled");
    assert.equal(volTop(clipOn(orig, 4)), 0, "the original Lee was in was not touched");
    // Mutes and In/Out on the copy as they were (A6 muted by Lee, In 0.5, Out 8).
    assert.deepEqual([0, 1, 2, 3, 4, 5].map(function (t) { return copy.audioTracks[t].isMuted(); }), [false, false, false, false, false, true]);
    assert.equal(Number(copy._in) / F.TPS, 0.5); assert.equal(Number(copy._out) / F.TPS, 8);
    assert.ok(a.statuses.some(function (x) { return /Media Encoder \(you can work in another sequence; leave the TOOLKIT COPY alone\)/.test(x); }));
    assert.ok(!fs.existsSync(path.join(old, "dialogue-before.wav")), "old render cleared");
    assert.ok(fs.existsSync(path.join(old, "report.json")), "old report kept");
    assert.equal(fs.readdirSync(a.r.details.workFolder).filter(function (f) { return /\.wav$/.test(f); }).length, 0);

    // Media Encoder's file 2 s short, or the job failing, or not taken: rendered in Premiere instead, and said so.
    var b = await go("short", false);
    assert.equal(b.r.ok, true, b.r.error);
    var nb = b.h.P.mutations.filter(function (x) { return /^render /.test(x); }).length;
    assert.ok(nb >= 2);
    assert.match(b.r.summary, /0 of \d renders in Media Encoder \(\d in Premiere: Media Encoder's file is [\d.]+ s long, not [\d.]+ s\)/);
    var c = await go("error", false);
    assert.equal(c.r.ok, true, c.r.error); assert.match(c.r.summary, /Media Encoder: fake encoder error/);
    var d = await go("refuse", false);
    assert.equal(d.r.ok, true, d.r.error); assert.match(d.r.summary, /Media Encoder would not take the render/);
    [b, c, d].forEach(function (x) {
      var cp2 = x.h.P.project.sequences[1];
      assert.deepEqual([0, 1, 2, 3, 4, 5].map(function (t) { return cp2.audioTracks[t].isMuted(); }), [false, false, false, false, false, true]);
    });
  } finally { process.env.HOME = REAL_HOME; }
});

test("the copy is gone mid-run: stops, nothing more changed", async function () {
  var calls = [];
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var h = F.load({ name: "Ep 1 TOOLKIT COPY", layout: [{ name: "A1", clips: [] }] });
  // The jsx side alone: an id that is not in the project.
  var r = await h.evalSkill({ action: "apply", clips: [], sequenceId: "nope" });
  assert.equal(r.ok, false); assert.match(r.error, /no longer in the project/);
  var f = await h.evalSkill({ action: "front", sequenceId: h.P.main.sequenceID });
  assert.equal(f.ok, true);
});

test("Dialogue peaks up to: 0 dBFS lifts a short line a loud word held under -16 by 1 dB; -1 dBFS as before when not set", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue peak "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  // Tony's line, 2.4 s (under 3 s: no phrase keys, so the whole clip is what the ceiling holds), at
  // +9 dB: speech about -23 LUFS, peaking about 18 dB over that.
  function lay() {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    t.push({ name: "Tony", clips: [{ name: "tony.wav", start: 1, source: scale(decode([TONY_DIR, 241.48, 2.4]), 9) }] });
    return t;
  }
  async function go(peakMax) {
    var h = F.load({ name: "Ep 1", layout: lay() });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5", target: -16, peakMax: peakMax, limit: false });
    assert.equal(r.ok, true, r.error);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    // What the clip measures now: the fake renders it through Volume and Amplify.
    var wav = path.join(home, "now-" + String(peakMax) + ".wav");
    await h.evalSkill({ action: "render", tracks: [4], path: wav, range: null, sequenceId: h.P.project.activeSequence.sequenceID });
    var got = JSON.parse(cp.execFileSync(process.env.PENY_PY || "python3", [path.join(SKILL, "analyse.py")], { input: JSON.stringify({ mode: "check", wav: wav, ffmpeg: FFMPEG, clips: [{ a: 1, b: 3.4, track: 4, id: "x" }] }) }).toString())[0];
    console.log("  peaks up to " + (peakMax === undefined ? "(not set)" : peakMax) + ": speech " + got.loudness + " LUFS, peak " + got.peak + " dBFS; " + r.summary);
    return { got: got, rep: rep };
  }
  try {
    var before = await go(undefined), after = await go(0);
    assert.ok(before.got.peak <= -0.9, "held at -1 dBFS: " + before.got.peak);
    assert.ok(before.got.loudness < -17, "held short of -16: " + before.got.loudness);
    assert.ok(after.got.loudness > before.got.loudness + 0.6, "about 1 dB louder: " + before.got.loudness + " -> " + after.got.loudness);
    assert.ok(after.got.peak <= 0.1, "never past 0 dBFS: " + after.got.peak);
    var bad = await (function () {
      delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
      var calls = [], mod = require(path.join(SKILL, "panel.js"))({ evalSkill: function (p) { calls.push(p); return Promise.resolve({ ok: false, error: "no" }); }, skillDir: SKILL, status: function () {}, log: function () {} });
      return mod.actions.run({ tracks: "A5", peakMax: "2" }).then(function (r) { r.calls = calls.length; return r; });
    }());
    assert.equal(bad.ok, false); assert.match(bad.error, /Dialogue peaks up to "2" not understood \(-12 to 0 dBFS/); assert.equal(bad.calls, 0);
  } finally { process.env.HOME = REAL_HOME; }
});

test("Dialogue limiter: lines a loud word held under -16 reach it (within 1.2 dB), one Hard Limiter at -1 after the Amplify; re-run adds none", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue limit "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  function lay() {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    t.push({ name: "Tony", clips: [{ name: "tony.wav", start: 1, source: scale(decode([TONY_DIR, 241.48, 2.4]), 9) }] });   // A5: short, loud word
    t.push({ name: "Laura", clips: [{ name: "laura.wav", start: 5, source: decode(LAURA) }] });                            // A6: needs Amplify too
    t.push({ name: "Chris", clips: [{ name: "chris.wav", start: 9, source: decode(CHRIS_LONG) }] });                        // A7: long, phrase keys
    return t;
  }
  function measureNow(h, t, a, b) {
    var wav = path.join(home, "now-" + t + "-" + Date.now() + ".wav");
    return h.evalSkill({ action: "render", tracks: [t], path: wav, range: null }).then(function () {
      return JSON.parse(cp.execFileSync("python3", [path.join(SKILL, "analyse.py")], { input: JSON.stringify({ mode: "check", wav: wav, ffmpeg: FFMPEG, clips: [{ a: a, b: b, track: t, id: "x" }] }) }).toString())[0];
    });
  }
  async function go(h, limit) {
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5-A7", target: -16, limit: limit, ame: false, zeroBase: false, sharedBoost: false });
    assert.equal(r.ok, true, r.error);
    return r;
  }
  try {
    var h = F.load({ name: "Ep 1", layout: lay() });
    var r = await go(h, true);
    console.log("  " + r.summary);
    var copy = h.P.project.activeSequence;
    var tony = await measureNow(h, 4, 1, 3.4), laura = await measureNow(h, 5, 5, 7.04), chris = await measureNow(h, 6, 9, 25.84);
    console.log("  Tony " + tony.loudness + " LUFS / " + tony.peak + " dBFS, Laura " + laura.loudness + " / " + laura.peak + ", Chris " + chris.loudness + " / " + chris.peak);
    console.log("  limiters: " + JSON.stringify([4, 5, 6].map(function (t) { return clipOn(copy, t)._hl(); })) + " amps " + JSON.stringify([4, 5, 6].map(function (t) { return clipOn(copy, t)._ampDb(); })));
    assert.ok(Math.abs(tony.loudness + 16) <= 1.2, "Tony reaches -16: " + tony.loudness);
    [tony, laura, chris].forEach(function (x) { assert.ok(x.peak <= -0.9, "never past -1 dBFS: " + x.peak); assert.ok(Math.abs(x.loudness + 16) <= 1.2, "near -16: " + x.loudness); });
    var th = clipOn(copy, 4)._hl();
    assert.equal(th.length, 1); assert.equal(th[0].max, -1); assert.equal(th[0].boost, 0); assert.equal(th[0].bypass, false);
    // Laura: Amplify first, then the limiter.
    var lh = clipOn(copy, 5)._hl(), la = clipOn(copy, 5).components;
    if (lh.length) {
      var ampAt = -1; for (var i = 0; i < la.numItems; i++) if (la[i].displayName === "Amplify") ampAt = i;
      assert.ok(lh[0].at > ampAt, "limiter after the Amplify");
    }
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    assert.ok(rep.limited.length >= 1, JSON.stringify(rep.limited));
    assert.match(r.summary, /with a Hard Limiter at -1 dB for their loudest words/);
    // Re-run on the copy: no second limiter or Amplify, still on target.
    var r2 = await go(h, true);
    var copy2 = h.P.project.activeSequence;
    assert.equal(copy2, copy, "same copy");
    [4, 5, 6].forEach(function (t) { assert.ok(clipOn(copy2, t)._hl().length <= 1, "one limiter at most"); assert.ok(clipOn(copy2, t)._ampDb().length <= 1, "one Amplify at most"); });
    var tony2 = await measureNow(h, 4, 1, 3.4);
    assert.ok(Math.abs(tony2.loudness + 16) <= 1.2, "still on target: " + tony2.loudness);
    // Limiter off (as before): no limiter added, Tony held by the -1 dBFS ceiling.
    var h3 = F.load({ name: "Ep 1", layout: lay() });
    await go(h3, false);
    var t3 = await measureNow(h3, 4, 1, 3.4);
    assert.deepEqual(clipOn(h3.P.project.activeSequence, 4)._hl(), []);
    assert.ok(t3.loudness < -17.5, "held under: " + t3.loudness);
  } finally { process.env.HOME = REAL_HOME; }
});

test("skipNat (one dialogue box on the combined button): a track named with NAT is not levelled; the others are", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue nat "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    t.push({ name: "Tony", clips: [{ name: "tony.wav", start: 1, source: scale(decode(TONY_A), 9) }] });
    t.push({ name: "Dialogue_NAT", clips: [{ name: "nat.wav", start: 10, source: scale(decode(TONY_B), 9) }] });
    var h = F.load({ name: "Ep 1", layout: t });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5-A6", target: -16, skipNat: true, ame: false });
    assert.equal(r.ok, true, r.error);
    var copy = h.P.project.activeSequence;
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    assert.deepEqual(rep.levelled.map(function (c) { return c.track; }), [4], "only Tony measured and planned");
    assert.equal(volTop(clipOn(copy, 5)), 0, "NAT untouched"); assert.equal(clipOn(copy, 5)._level._tv, false);
    assert.match(r.summary, /^1 clips levelled/);
  } finally { process.env.HOME = REAL_HOME; }
});

test("NAT track in the dialogue box, no skipNat (Lee, 14 Dec 19:09): its quiet speech is levelled, its no-speech clip left alone", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue nat on "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    t.push({ name: "Tony", clips: [{ name: "tony.wav", start: 1, source: decode(TONY_A) }] });
    t.push({ name: "NAT + Dialogue", clips: [{ name: "nat.wav", start: 10, source: scale(decode(TONY_B), -8) }, { name: "nathiss.wav", start: 30, source: hiss(4, -40) }] });
    var h = F.load({ name: "Ep 1", layout: t });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    function natNow() {
      var wav = path.join(home, "nat-" + Date.now() + ".wav");
      return h.evalSkill({ action: "render", tracks: [5], path: wav, range: null }).then(function () {
        return JSON.parse(cp.execFileSync("python3", [path.join(SKILL, "analyse.py")], { input: JSON.stringify({ mode: "check", wav: wav, ffmpeg: FFMPEG, clips: [{ a: 10, b: 10 + TONY_B[2], track: 5, id: "x" }] }) }).toString())[0];
      });
    }
    var r = await mod.actions.run({ tracks: "A5-A6", target: -16, ame: false, zeroBase: false });
    assert.equal(r.ok, true, r.error);
    var copy = h.P.project.activeSequence;
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    assert.ok(rep.levelled.some(function (c) { return c.track === 5 && c.action === "set" && c.want > 3; }), "NAT speech planned up: " + JSON.stringify(rep.levelled.map(function (c) { return [c.track, c.action, c.want]; })));
    assert.ok(rep.noSpeech.some(function (c) { return c.track === 5; }), "hiss clip listed as no speech");
    var before = rep.levelled.filter(function (c) { return c.track === 5; })[0].loudness, after = await natNow();
    assert.ok(after.loudness > before + 3, "NAT speech raised: " + before + " -> " + after.loudness);
    // Same rule as every dialogue clip: to -16, or until its loudest word reaches -1 dBFS (limiter off).
    assert.ok(Math.abs(after.loudness + 16) < 1.6 || Math.abs(after.peak + 1) < 0.6, "NAT speech near -16 or peaks at -1: " + after.loudness + " / " + after.peak);
    console.log("NAT clip " + before + " -> " + after.loudness + " LUFS, peak " + after.peak);
    assert.ok(!h.P.mutations.some(function (m) { return /^nathiss\.wav/.test(m); }), "hiss untouched: " + h.P.mutations.join(", "));
  } finally { process.env.HOME = REAL_HOME; }
});

test("Level marked clips: runs (it used to stop at once on a missing setting)", async function () {
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var calls = [], mod = require(path.join(SKILL, "panel.js"))({ evalSkill: function (p) { calls.push(p.action); return Promise.resolve({ ok: true, details: { markers: [] } }); }, skillDir: SKILL, status: function () {}, log: function () {} });
  var r = await mod.actions.marked({});
  assert.equal(r.ok, false);
  assert.match(r.error, /No "needs gain" markers on this sequence/);
  assert.deepEqual(calls, ["marked"]);
});

test("Target loudness box: a value it cannot read stops before anything changes", async function () {
  var calls = [];
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: function (p) { calls.push(p); return Promise.resolve({ ok: false, error: "no" }); }, skillDir: SKILL, status: function () {}, log: function () {} });
  var r = await mod.actions.run({ tracks: "A5", target: "loud" });
  assert.equal(r.ok, false); assert.match(r.error, /Target loudness "loud" not understood.*Nothing was changed/);
  var r2 = await mod.actions.run({ tracks: "A5", target: "-3" });
  assert.equal(r2.ok, false);
  assert.equal(calls.length, 0);
});

test("premiere.jsx stays ExtendScript-safe (ES3)", function () {
  var src = fs.readFileSync(path.join(SKILL, "premiere.jsx"), "utf-8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "").replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, "\"\"");
  var bad = [];
  src.split("\n").forEach(function (line, i) {
    if (/\b(let|const)\s+[A-Za-z_$]/.test(line) || /=>/.test(line) || /`/.test(line) || /\bJSON\./.test(line) ||
      /\.(forEach|map|filter|reduce|some|every|indexOf|trim)\s*\(/.test(line) || /\bObject\.(keys|create|defineProperty)\b/.test(line) || /,\s*[}\]]/.test(line))
      bad.push((i + 1) + ": " + line.trim());
  });
  assert.deepEqual(bad, []);
  new (require("vm").Script)(fs.readFileSync(path.join(SKILL, "premiere.jsx"), "utf-8"));
});

test("pump check: room tone lifted 6 dB in one pause only is caught; an even lift is not", function () {
  var py = "import sys; sys.path.insert(0, sys.argv[1]); import numpy as np, analyse as A\n" +
    "sp=np.zeros(60,bool); sp[0:10]=True; sp[20:30]=True; sp[40:60]=True\n" +
    "m=np.full(60,-20.0); m[~sp]=-50.0; P=A.pauses(dict(speech=sp,m=m)); m2=m.copy(); m2[30:40]+=6\n" +
    "print(len(P), A.pump(P,dict(speech=sp,m=m+4)), A.pump(P,dict(speech=sp,m=m2)))";
  var out = cp.execFileSync("python3", ["-c", py, SKILL]).toString().trim().split(" ").map(Number);
  assert.deepEqual(out, [2, 0, 6]);
});

// Lee, 14 Dec 2026 23:30: "the channel volume to have a nice baseline of 0DB then alter from there".
test("Volume baseline 0 dB with volumeFirst off (14 Dec 23:30 mode): old Volume +10 with keys cleared, Volume moves around 0, raise in the Input Boost, on target", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue zero "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    t.push({ name: "IV", clips: [{ name: "chris.wav", start: 1, source: scale(decode(CHRIS_LONG), -12) }, { name: "laura.wav", start: 20, source: decode(LAURA) }] });
    var h = F.load({ name: "Ep 1", layout: t, deadAmplify: true });
    // Lee's old levels on the original: Chris at +10 dB with two keys, Laura flat at +12.
    var o = h.P.main.audioTracks[4].clips;
    o[0]._level._tv = true; o[0]._level._keys = [{ t: o[0].inPoint.seconds + 1, v: Math.pow(10, (10 - 15) / 20) }, { t: o[0].inPoint.seconds + 5, v: Math.pow(10, (4 - 15) / 20) }];
    o[1]._level._value = Math.pow(10, (12 - 15) / 20);
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5", target: -16, ame: false, sharedBoost: false, volumeFirst: false });
    assert.equal(r.ok, true, r.error);
    var copy = h.P.project.activeSequence, tr = copy.audioTracks[4].clips;
    [0, 1].forEach(function (q) {
      var c = tr[q], v = c._level._tv ? c._level._keys.map(function (k) { return db(k.v); }) : [db(c._level._value)];
      console.log("zero base clip " + q + ": Volume " + JSON.stringify(v) + " HL " + JSON.stringify(c._hl()));
      v.forEach(function (x) { assert.ok(x <= 3.05 && x >= -3.05, "clip " + q + " Volume " + x); });
      assert.equal(c._hl().length, 1); assert.ok(c._hl()[0].boost > 10, JSON.stringify(c._hl()));
    });
    // Original untouched.
    assert.equal(o[0]._level._keys.length, 2); assert.equal(db(o[1]._level._value), 12);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    assert.deepEqual(rep.outside, [], JSON.stringify(rep.outside));
  } finally { process.env.HOME = REAL_HOME; }
});

// Lee, 14 Dec 2026 23:35: "the hard limiter is different on every clip. Can it just average out".
test("same Input Boost on every clip (sharedBoost on, 14 Dec 23:35 mode): one shared value, Volume makes up each clip's difference, all on target", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 400000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue shared "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    var srcs = [scale(decode(TONY_A), -10), decode(CHRIS_LONG), scale(decode(TONY_B), -16), decode(LAURA)], at = 1, cl = [];
    srcs.forEach(function (x, k) { cl.push({ name: "s" + k + ".wav", start: at, source: x }); at += x.length / F.SR; });
    t.push({ name: "IV", clips: cl });
    var h = F.load({ name: "Ep 1", layout: t, deadAmplify: true });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5", target: -16, ame: false, sharedBoost: true });
    assert.equal(r.ok, true, r.error);
    var tr = h.P.project.activeSequence.audioTracks[4].clips, boosts = [], vols = [];
    for (var q = 0; q < tr.numItems; q++) {
      boosts.push(tr[q]._hl().map(function (x) { return x.boost; }));
      vols.push(tr[q]._level._tv ? tr[q]._level._keys.map(function (k) { return db(k.v); }) : [db(tr[q]._level._value)]);
    }
    console.log("shared: boosts " + JSON.stringify(boosts) + " Volume " + JSON.stringify(vols));
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    var B = rep.levelled[0].shared;
    assert.ok(B > 0, "shared " + B);
    // Every clip has one Hard Limiter at the shared boost, unless it needs more than Volume +15 gives on top.
    boosts.forEach(function (b, k) { assert.equal(b.length, 1); assert.ok(Math.abs(b[0] - B) < 0.01 || vols[k].some(function (v) { return v > 14.9; }), "clip " + k + " boost " + b + " vs " + B); });
    assert.ok(boosts.filter(function (b) { return Math.abs(b[0] - B) < 0.01; }).length >= 3, "most share it");
    assert.deepEqual(rep.outside, [], JSON.stringify(rep.outside));
  } finally { process.env.HOME = REAL_HOME; }
});

// Lee, 15 Dec 2026 13:10 ("Insane amount of channel volume changes"): one RED take on A18 cut into
// pieces was levelled piece by piece, so Volume jumped 2 -> 13 -> 4 -> 9 dB from cut to cut and a
// no-speech piece was left ~16 dB under its neighbours. Pieces of one take now sit together.
test("one take cut into pieces (same source, side by side): gain moves 2 dB at most from piece to piece, a no-speech piece follows its neighbours", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 400000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue take "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    var x = decode(CHRIS_LONG), cut = function (a, b, d) { return scale(x.slice(Math.round(a * F.SR), Math.round(b * F.SR)), d); };
    // The same take as Lee's A18 (15 Dec report: pieces wanting +2, +13, +4, +9, +8 dB): lines,
    // a piece that is mostly room tone with one faint word (his +13 piece, 13% speech at -43
    // LUFS), a piece with no speech, and the speaker a little louder or quieter from piece to piece.
    var faint = new Float32Array(Math.round(3.9 * F.SR)), rt = hiss(3.9, -58), fw = cut(12.2, 12.9, -12);
    faint.set(rt); for (var z = 0; z < fw.length; z++) faint[Math.round(1.5 * F.SR) + z] += fw[z];
    var parts = [cut(0, 3.4, 1), faint, cut(3.4, 7.6, -2), hiss(1.2, -58), cut(7.6, 10.4, 2), cut(10.4, 16.8, -1)], at = 2, cl = [];
    parts.forEach(function (p, k) { cl.push({ name: "A002C001.R3D " + k, start: at, source: p, src: "take1" }); at += p.length / F.SR; });
    // A different take on the same track straight after: levelled on its own, as before.
    cl.push({ name: "other.wav", start: at + 0.2, source: scale(decode(TONY_A), -8), src: "take2" });
    t.push({ name: "MARTINV", clips: cl });
    var h = F.load({ name: "Ep 3", layout: t, deadAmplify: true });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5", target: -16, ame: false });
    assert.equal(r.ok, true, r.error);
    var tr = h.P.project.activeSequence.audioTracks[4].clips, g = [];
    for (var q = 0; q < tr.numItems; q++) {
      var lv = tr[q]._level, vs = lv._tv ? lv._keys.map(function (k) { return db(k.v); }) : [db(lv._value)];
      var boost = tr[q]._hl().reduce(function (s, h2) { return s + h2.boost; }, 0);
      g.push({ lo: Math.min.apply(null, vs) + boost, hi: Math.max.apply(null, vs) + boost, mid: (Math.min.apply(null, vs) + Math.max.apply(null, vs)) / 2 + boost });
    }
    console.log("take pieces, gain (Volume + Input Boost): " + JSON.stringify(g.map(function (y) { return [Math.round(y.lo * 10) / 10, Math.round(y.hi * 10) / 10]; })) + " | " + r.summary);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    // Where one piece ends and the next starts (same take): 2 dB apart at most (+ 0.6 for corrections).
    for (var k = 1; k < 6; k++) {
      var end = tr[k - 1]._level, start = tr[k]._level;
      var e = (end._tv ? db(end._keys[end._keys.length - 1].v) : db(end._value)) + tr[k - 1]._hl().reduce(function (s, h2) { return s + h2.boost; }, 0);
      var s0 = (start._tv ? db(start._keys[0].v) : db(start._value)) + tr[k]._hl().reduce(function (s, h2) { return s + h2.boost; }, 0);
      assert.ok(Math.abs(e - s0) <= 2.6, "cut " + k + ": " + e.toFixed(1) + " -> " + s0.toFixed(1) + " dB");
    }
    // The no-speech piece is levelled with its take (was left at 0 dB, ~16 dB under it).
    var ns = rep.levelled.filter(function (c) { return c.takeOnly; });
    assert.ok(ns.length >= 1, "no-speech piece levelled with its take");
    assert.ok(Math.abs(g[3].mid - g[2].mid) <= 2.6 && Math.abs(g[3].mid - g[4].mid) <= 2.6, "room tone piece " + g[3].mid.toFixed(1) + " vs " + g[2].mid.toFixed(1) + " / " + g[4].mid.toFixed(1));
    // The faint-word piece stays with its take (it was boosted ~11 dB over its neighbours).
    assert.ok(Math.abs(g[1].mid - g[0].mid) <= 2.6 && Math.abs(g[1].mid - g[2].mid) <= 2.6, "faint piece " + g[1].mid.toFixed(1) + " vs " + g[0].mid.toFixed(1) + " / " + g[2].mid.toFixed(1));
    // The other take is levelled on its own.
    assert.equal(rep.levelled.filter(function (c) { return !c.take; }).length, 1);
    assert.equal(rep.noSpeech.length, 0);
    assert.deepEqual(rep.outside, [], JSON.stringify(rep.outside));
  } finally { process.env.HOME = REAL_HOME; }
});


// Lee, 15 Dec 2026 15:24: "push it as far up as we can go with the volume on the clip then boost it
// to the correct point with the limiter. Seems overly compressed by the limiter."
test("default: Volume first up to +15 dB, Input Boost only past it, limiter only where needed and taking 1.5 dB at most", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 400000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue volfirst "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    // Needs ~+6, ~+12, ~+26 (past Volume's top), and one already loud.
    var srcs = [scale(decode(TONY_A), -4), decode(CHRIS_LONG), scale(decode(LAURA), -10), scale(decode(TONY_B), 8)], at = 1, cl = [];
    srcs.forEach(function (x, k) { cl.push({ name: "v" + k + ".wav", start: at, source: x }); at += x.length / F.SR + 0.5; });
    t.push({ name: "IV", clips: cl });
    var h = F.load({ name: "Ep 1", layout: t, deadAmplify: true });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5", target: -16, ame: false });
    assert.equal(r.ok, true, r.error);
    var tr = h.P.project.activeSequence.audioTracks[4].clips, rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8")), rows = [];
    for (var q = 0; q < tr.numItems; q++) {
      var lv = tr[q]._level, vs = lv._tv ? lv._keys.map(function (k) { return db(k.v); }) : [db(lv._value)];
      rows.push({ vtop: Math.max.apply(null, vs), hl: tr[q]._hl().map(function (x) { return x.boost; }) });
    }
    console.log("volume first: " + JSON.stringify(rows) + " | " + r.summary);
    assert.ok(rep.levelled.every(function (c) { return c.shared === undefined; }), "no shared boost");
    rows.forEach(function (x, k) {
      var b = x.hl.reduce(function (s2, y) { return s2 + y; }, 0);
      // A boost only when Volume is at its top.
      if (b > 0.05) assert.ok(x.vtop >= 14.9, "clip " + k + " boost " + b + " with Volume only " + x.vtop);
    });
    // The loud line: Volume alone gets it there, no Input Boost.
    assert.ok(rows[3].vtop < 14.9 && rows[3].hl.every(function (y) { return y < 0.05; }), "loud line " + JSON.stringify(rows[3]));
    assert.ok(rows[2].hl.length === 1 && rows[2].hl[0] > 5, "the very quiet line is boosted past +15: " + JSON.stringify(rows[2]));
    rep.levelled.forEach(function (c) { if (c.limit) assert.ok(c.limitBy <= 1.55, "planned limiting " + c.limitBy + " dB at " + c.a); });
    assert.deepEqual(rep.clipping, [], JSON.stringify(rep.clipping));
  } finally { process.env.HOME = REAL_HOME; }
});

// Lee, 16 Dec 2026: a line at 6:11 played about 3 dB hot (Volume +4.6, no limiter) where the run
// had set +1.3 and a limiter. Every clip a run changed is now read back at its end; what no longer
// matches gets a red "not as set" marker and is named in the summary.
test("not as set: Volume moved, limiter gone, bypassed or changed, clip gone; nothing when all matches", function () {
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var N = require(path.join(SKILL, "panel.js"))({ evalSkill: function () {}, skillDir: SKILL, status: function () {}, log: function () {} }).notAsSet;
  var set = { found: true, vol: 1.26, keyed: false, hls: [{ max: -1, boost: 0, bypass: false }] };
  assert.deepEqual(N(set, JSON.parse(JSON.stringify(set))), []);
  assert.deepEqual(N(set, { found: true, vol: 1.3, keyed: false, hls: [{ max: -1, boost: 0.05, bypass: false }] }), [], "rounding is not a change");
  assert.match(N(set, { found: true, vol: 4.6, keyed: false, hls: [] }).join("|"), /Volume now 4\.6 dB, set to 1\.3 dB\|1 Hard Limiter\(s\) missing/);
  assert.match(N(set, { found: true, vol: 1.26, keyed: false, hls: [{ max: -1, boost: 0, bypass: true }] }).join(), /bypassed/);
  assert.match(N(set, { found: true, vol: 1.26, keyed: false, hls: [{ max: -1, boost: 6, bypass: false }] }).join(), /Input Boost now 6 dB, set to 0 dB/);
  assert.match(N(set, { found: true, vol: 1.26, keyed: true, hls: set.hls }).join(), /Volume now keyed/);
  assert.deepEqual(N(set, { found: false }), ["the clip is gone from its track"]);
});

test("jsx state reads Volume and Hard Limiters as set; a hand change shows; \"not as set\" markers are red", async function () {
  var src = hiss(3, -30);
  var h = F.load({ name: "Ep 1 TOOLKIT COPY", layout: [{ name: "A1", clips: [] }, { name: "IV", clips: [{ name: "iv.wav", start: 2, source: src }] }] });
  var it = h.P.project.activeSequence.audioTracks[1].clips[0], id = String(it.nodeId);
  var a = await h.evalSkill({ action: "apply", clips: [{ track: 1, id: id, delta: 1.3, hl: { index: -1, max: -1, boost: 0 } }] });
  assert.equal(a.ok, true, a.error);
  var s1 = (await h.evalSkill({ action: "state", clips: [{ track: 1, id: id }, { track: 1, id: "gone" }] })).details.states;
  near(s1[0].vol, 1.3, 0.01); assert.equal(s1[0].keyed, false); assert.equal(s1[0].hls.length, 1);
  near(s1[0].hls[0].max, -1, 0.01); near(s1[0].hls[0].boost, 0, 0.01); assert.equal(s1[1].found, false);
  // Lee (or anything else) changes the clip after: Volume +4.6, limiter bypassed.
  it._level._value = Math.pow(10, (4.6 - 15) / 20);
  for (var i = 0; i < it.components.numItems; i++) if (it.components[i].displayName === "Hard Limiter") it.components[i].properties[0]._value = true;
  var s2 = (await h.evalSkill({ action: "state", clips: [{ track: 1, id: id }] })).details.states[0];
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var N = require(path.join(SKILL, "panel.js"))({ evalSkill: function () {}, skillDir: SKILL, status: function () {}, log: function () {} }).notAsSet;
  assert.match(N(s1[0], s2).join("|"), /Volume now 4\.6 dB, set to 1\.3 dB\|Hard Limiter 1 bypassed/);
  var m = await h.evalSkill({ action: "markers", remove: ["not as set"], add: [{ t: 2, kind: "not as set", note: "x" }, { t: 3, kind: "check", note: "y" }] });
  assert.equal(m.ok, true, m.error);
  var seqM = h.P.project.activeSequence.markers, got = [], mk = seqM.getFirstMarker();
  while (mk) { got.push([mk.name, mk.color]); mk = seqM.getNextMarker(mk); }
  assert.deepEqual(got.filter(function (x) { return /not as set|check/.test(x[0]); }), [["Level Dialogue: not as set", 1], ["Level Dialogue: check", 4]]);
});

// Lee, 16 Dec 2026: "faster without losing any of the changes". Each Media Encoder render costs
// about 3 minutes (the project opening), so a clip whose correction did not move it is not pushed
// again, and a pass left with only such clips is not rendered.
test("stuck clip: not corrected again once a correction did not move it; no render for a pass with only stuck clips; the others still levelled", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 400000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue stuck "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home;
  try {
    var t = [];
    for (var i = 0; i < 4; i++) t.push({ name: "Audio " + (i + 1), clips: [] });
    var srcs = [scale(decode(TONY_A), -4), scale(decode(CHRIS_LONG), -6), scale(decode(TONY_B), -2)], at = 1, cl = [];
    srcs.forEach(function (x, k) { cl.push({ name: "v" + k + ".wav", start: at, source: x }); at += x.length / F.SR + 0.5; });
    t.push({ name: "IV", clips: cl });
    var h = F.load({ name: "Ep 1", layout: t, fixed: ["v1.wav"] });
    delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
    var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
    var r = await mod.actions.run({ tracks: "A5", target: -16, ame: false });
    assert.equal(r.ok, true, r.error);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    console.log("stuck: passes " + JSON.stringify(rep.passes) + " renders " + rep.renders.map(function (x) { return x.name; }).join(",") + " | " + r.summary);
    // before, after, pass1 (all three corrected or v1 alone), then v1 found stuck: no pass2 render.
    assert.ok(rep.renders.length <= 3, "renders: " + rep.renders.map(function (x) { return x.name; }).join(","));
    assert.match(r.summary, /1 clip\(s\) or take\(s\) that did not move when corrected not pushed again/);
    assert.ok(rep.passes.some(function (p) { return p.stuck >= 1 && !p.rendered; }), JSON.stringify(rep.passes));
    // The stuck clip is still named as off and marked; the others reach -16 within 1.5 dB.
    assert.ok(rep.outside.some(function (c) { return c.a < 1 + srcs[0].length / F.SR + 0.6 + srcs[1].length / F.SR && c.a > 1 + srcs[0].length / F.SR; }), JSON.stringify(rep.outside.map(function (c) { return c.a; })));
    assert.equal(rep.outside.length, 1, JSON.stringify(rep.outside.map(function (c) { return [c.a, c.loudness]; })));
  } finally { process.env.HOME = REAL_HOME; }
});
