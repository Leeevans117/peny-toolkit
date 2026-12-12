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
function db(v) { return Math.round((20 * Math.log10(v) + 15) * 100) / 100; }
function layout() {
  var tracks = [];
  for (var t = 0; t < 4; t++) tracks.push({ name: "Audio " + (t + 1), clips: [] });
  tracks.push({ name: "Laura", clips: [{ name: "laura.wav", start: 1, source: decode(LAURA) }] });                     // A5: quiet line, raw
  tracks.push({ name: "Chris", clips: [{ name: "chris.wav", start: 5, source: decode(CHRIS_LONG) }] });                // A6: long answer, raw
  tracks.push({ name: "Tony", clips: [{ name: "tony.wav", start: 24, source: scale(decode(TONY_A), 9) }] });          // A7: needs a few dB
  tracks.push({ name: "Whisper", clips: [{ name: "whisper.wav", start: 33, source: scale(decode(LAURA), -10) }] });   // A8: past the cap
  tracks.push({ name: "Own amp", clips: [{ name: "own.wav", start: 37, source: decode(TONY_B), amplify: [6] }] });    // A9: Lee's Amplify +6
  tracks.push({ name: "Hiss", clips: [{ name: "hiss.wav", start: 47, source: hiss(4, -40) }] });                     // A10: no speech
  return tracks;
}
function volTop(c) { return db(c._level._tv ? Math.max.apply(null, c._level._keys.map(function (k) { return k.v; })) : c._level._value); }
function clipOn(seq, t) { return seq.audioTracks[t].clips[0]; }
async function run(h, action) {
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: h.evalSkill, skillDir: SKILL, status: function () {}, log: function () {} });
  return mod.actions[action || "run"]({ tracks: "A5-A10" });
}

test("speech levelled to -20 LUFS with few keys; boost past +15 dB with Amplify; re-run without stacking; Lee's gain raised afterwards", { skip: HAVE ? false : "Ep 1 footage or ffmpeg not here", timeout: 300000 }, async function () {
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "level dialogue "));
  process.env.PYTHONUSERBASE = process.env.PYTHONUSERBASE || path.join(REAL_HOME, "Library", "Python", "3.9");
  process.env.HOME = home; // keeps the boost file out of Lee's own
  var T = [4, 5, 6, 7, 8, 9];
  try {
    var h = F.load({ name: "Ep 1", layout: layout() });
    var r = await run(h);
    assert.equal(r.ok, true, r.error);
    console.log("run 1: " + r.summary);
    var copy = h.P.project.activeSequence, orig = h.P.main;
    assert.equal(copy.name, "Ep 1 TOOLKIT COPY");
    // Original untouched.
    T.forEach(function (t) { assert.equal(db(clipOn(orig, t)._level._value), 0); assert.equal(clipOn(orig, t)._level._tv, false); });
    assert.deepEqual(clipOn(orig, 8)._ampDb(), [6]);
    assert.deepEqual(clipOn(orig, 4)._ampDb(), []);
    var rep = JSON.parse(fs.readFileSync(path.join(r.details.workFolder, "report.json"), "utf-8"));
    var amp1 = {}, keys1 = {};
    T.forEach(function (t) {
      var c = clipOn(copy, t); amp1[t] = c._ampDb(); keys1[t] = c._level._keys.map(function (k) { return [Math.round(k.t * 100) / 100, db(k.v)]; });
      var pl = rep.levelled.filter(function (x) { return x.track === t; })[0];
      console.log("  A" + (t + 1) + " Volume top " + volTop(c) + " Amplify " + JSON.stringify(amp1[t]) + " keys " + JSON.stringify(keys1[t]) +
        (pl ? " speech " + pl.loudness + " LUFS, " + pl.phrases + " phrase value(s)" : ""));
    });
    // Laura: Volume +15, one Amplify, added at the end of her effects.
    assert.equal(amp1[4].length, 1); assert.ok(amp1[4][0] > 10, amp1[4]);
    assert.equal(copy.audioTracks[4].clips[0].components[copy.audioTracks[4].clips[0].components.numItems - 1].displayName, "Amplify");
    // Chris's long answer: quiet phrases raised with a few keys (two per change), Volume <= +15.
    assert.ok(keys1[5].length >= 2 && keys1[5].length <= 12, JSON.stringify(keys1[5]));
    assert.ok(keys1[5].every(function (k) { return k[1] <= 15.001; }));
    // Tony: no Amplify. Whisper: capped at +24 and still marked. Own amp: Lee's +6 untouched, first.
    assert.deepEqual(amp1[6], []);
    assert.deepEqual(amp1[7], [24]);
    assert.equal(amp1[8][0], 6);
    // Hiss: left exactly as it was, marked for a listen.
    assert.equal(volTop(clipOn(copy, 9)), 0); assert.equal(clipOn(copy, 9)._level._tv, false); assert.deepEqual(clipOn(copy, 9)._ampDb(), []);
    var marks = copy._markers.map(function (m) { return m.name + " " + m.comments; }).sort();
    assert.equal(marks.length, 2, marks.join("\n"));
    assert.match(marks[0], /^Level Dialogue: check A10 .*no clear speech found; left as it was/);
    assert.match(marks[1], /^Level Dialogue: needs gain A8 .*boosted \+24 dB and still too quiet/);
    assert.ok(rep.boosted.every(function (b) { return /^boosted \+\d/.test(b.note); }));
    // Every levelled clip's speech within 1.5 dB of -20 LUFS in the fake's render (bar the whisper).
    assert.deepEqual(rep.outside.filter(function (c) { return c.track !== 7; }), []);
    assert.deepEqual(rep.clipping.map(function (c) { return "A" + (c.track + 1) + " " + c.peak; }), []);

    // Re-run on the copy: same Amplify moved (no new one), values about the same, no new keys.
    var adds = h.P.mutations.filter(function (m) { return /addAudioEffect/.test(m); }).length;
    var r2 = await run(h);
    assert.equal(r2.ok, true, r2.error);
    console.log("run 2: " + r2.summary);
    assert.equal(h.P.mutations.filter(function (m) { return /addAudioEffect/.test(m); }).length, adds, "a re-run added an Amplify");
    [4, 7].forEach(function (t) { var a = clipOn(copy, t)._ampDb(); assert.equal(a.length, 1); assert.ok(Math.abs(a[0] - amp1[t][0]) < 0.6, "A" + (t + 1) + " " + a + " vs " + amp1[t]); });
    assert.equal(clipOn(copy, 8)._ampDb()[0], 6);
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
    var a3 = clipOn(copy, 4)._ampDb();
    console.log("after +12 dB Audio Gain: Laura Amplify " + a3 + " (was " + amp1[4] + ")");
    assert.equal(a3.length, 1); assert.ok(Math.abs(a3[0] - (amp1[4][0] - 12)) < 0.6, a3);
    assert.ok(!h.P.mutations.some(function (m) { return m === "SAVE"; }));
  } finally { process.env.HOME = REAL_HOME; }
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
