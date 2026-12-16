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
// The timing tests below pass into: 0, delay: 0.1 (fully down as the line starts, fade up 0.1 s after: the 19:51 / 21:13 shape);
// the 21:27 overlap (INTO) has its own test after them.
test("ramps (Lee, 12 Dec 19:51): down over 0.6 s ending at speech, up over 0.6 s from 0.1 s after it; Volume -14 under dialogue", function () {
  assert.equal(P.DIP, -14); assert.equal(P.FULL, -20); assert.equal(P.DOWN_RAMP, 0.6); assert.equal(P.UP_RAMP, 0.6);
  var r = P.plan({ into: 0, delay: 0.1, regions: [{ a: 20, b: 25, level: P.FULL }], music: [{ key: "m", start: 0, end: 60, gainDb: -6 }] });
  near(P.valueAt(r.curve, 19.3), -6); near(P.valueAt(r.curve, 19.7), -13, 0.1); near(P.valueAt(r.curve, 20), -20);
  near(P.valueAt(r.curve, 25.1), -20); near(P.valueAt(r.curve, 25.4), -13, 0.1); near(P.valueAt(r.curve, 25.7), -6);
  var k = r.clips[0].keys.map(function (x) { return [x.t, x.db]; });
  // Volume = total - gain (-6): 0 dB up, -14 dB down (what Lee reads on the rubber band); two
  // keys per edge, none at the clip's edges (it starts and ends at the steady up level).
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 19.4) < 0.02 && x[1] === 0; }), JSON.stringify(k));
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 20) < 0.02 && x[1] === -14; }), JSON.stringify(k));
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 25.1) < 0.02 && x[1] === -14; }), JSON.stringify(k));
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 25.7) < 0.02 && x[1] === 0; }), JSON.stringify(k));
  // Other settings are passed straight through (skill.json): 1 s down, 1.5 s up.
  var r2 = P.plan({ into: 0, delay: 0.1, regions: [{ a: 20, b: 25, level: P.FULL }], down: 1, upRamp: 1.5, music: [{ key: "m", start: 0, end: 60, gainDb: -6 }] });
  assert.deepEqual(r2.clips[0].keys.map(function (x) { return [x.t, x.db]; }), [[19, 0], [20, -14], [25.1, -14], [26.6, 0]]);
  assert.equal(k.length, 4);
});
test("short gaps (Lee, 12 Dec 21:13): 2 s gap rises 7 dB and dips again; 1 s gap stays down; 4 s gap comes fully up", function () {
  assert.equal(P.GAP_BUMP, 7); assert.equal(P.GAP_FILL, 3);
  function keys(gap, o) {
    var x = { into: 0, delay: 0.1, regions: [{ a: 10, b: 14, level: P.FULL }, { a: 14 + gap, b: 20, level: P.FULL }], music: [{ key: "m", start: 0, end: 40, gainDb: -6 }] };
    for (var k in o || {}) x[k] = o[k];
    return P.plan(x).clips[0].keys.map(function (p) { return [p.t, p.db]; });
  }
  // 2 s: Volume -14 -> -7 over 0.6 s from 0.1 s after the line, flat top, back to -14 over
  // 0.6 s ending at the next line. Two keys per edge, none in the holds.
  assert.deepEqual(keys(2), [[9.4, 0], [10, -14], [14.1, -14], [14.7, -7], [15.4, -7], [16, -14], [20.1, -14], [20.7, 0]]);
  // 1 s: no room for both fades and the lead (1.3 s): stays down, no bump.
  assert.deepEqual(keys(1), [[9.4, 0], [10, -14], [20.1, -14], [20.7, 0]]);
  // 1.3 s exactly fits: a bump with no flat top (up ramp straight into the down ramp).
  assert.equal(keys(1.3).length, 7);
  // 4 s: full rise to 0 dB Volume as before.
  assert.deepEqual(keys(4), [[9.4, 0], [10, -14], [14.1, -14], [14.7, 0], [17.4, 0], [18, -14], [20.1, -14], [20.7, 0]]);
  // Settings: bump 0 keeps every short gap down; 5 s full rise makes a 4 s gap a bump.
  assert.deepEqual(keys(2, { bump: 0 }), [[9.4, 0], [10, -14], [20.1, -14], [20.7, 0]]);
  assert.deepEqual(keys(4, { gap: 5 }), [[9.4, 0], [10, -14], [14.1, -14], [14.7, -7], [17.4, -7], [18, -14], [20.1, -14], [20.7, 0]]);
  // A bump never goes past the up level, and never above either neighbour's full rise.
  assert.deepEqual(keys(2, { bump: 30 }), [[9.4, 0], [10, -14], [14.1, -14], [14.7, 0], [15.4, 0], [16, -14], [20.1, -14], [20.7, 0]]);
});
test("a lighter duck inside a deeper one never pulls the music up; ramps never fight", function () {
  var r = P.plan({ into: 0, delay: 0.1, regions: [{ a: 10, b: 20, level: -18 }, { a: 12, b: 14, level: -11 }], music: [{ key: "m", start: 0, end: 40, gainDb: -6 }] });
  for (var t = 10; t <= 20.1; t += 0.05) assert.ok(P.valueAt(r.curve, t) <= -17.99, "at " + t);
  // The curve only ever moves one way between corners (no zigzag).
  for (var i = 2; i < r.curve.length; i++) assert.ok(r.curve[i][0] > r.curve[i - 1][0]);
});
test("fade down overlaps the line (Lee, 12 Dec 21:27): starts 0.2 s before it, down 0.4 s into it; no quiet hole; fade up from the line end (21:31)", function () {
  assert.equal(P.INTO, 0.4);
  function keys(regions, o) {
    var x = { regions: regions, music: [{ key: "m", start: 0, end: 40, gainDb: -6 }] };
    for (var k in o || {}) x[k] = o[k];
    return P.plan(x).clips[0].keys.map(function (p) { return [p.t, p.db]; });
  }
  var L = P.FULL;
  // One line 10-14: Lee's own Ep 1 timing (fade from 0.2 s before to 0.4 s in); fade up from the line end.
  var k = keys([{ a: 10, b: 14, level: L }]);
  assert.deepEqual(k, [[9.8, 0], [10.4, -14], [14, -14], [14.6, 0]]);
  // The music is still partly up as the line starts (no hole): a third of the way down (Volume about -4.7).
  near(P.valueAt(P.plan({ regions: [{ a: 10, b: 14, level: L }], music: [] }).curve, 10), P.UP + (L - P.UP) / 3, 0.1);
  // Short gap bump: the dip back down also lands 0.4 s into the next line.
  assert.deepEqual(keys([{ a: 10, b: 14, level: L }, { a: 16, b: 20, level: L }]), [[9.8, 0], [10.4, -14], [14, -14], [14.6, -7], [15.8, -7], [16.4, -14], [20, -14], [20.6, 0]]);
  // Full rise in a long gap: same.
  assert.deepEqual(keys([{ a: 10, b: 14, level: L }, { a: 18, b: 20, level: L }]), [[9.8, 0], [10.4, -14], [14, -14], [14.6, 0], [17.8, 0], [18.4, -14], [20, -14], [20.6, 0]]);
  // A gap that stays down (1 s) stays down (the smallest bump is 1.2 s: fade up + fade down).
  assert.deepEqual(keys([{ a: 10, b: 14, level: L }, { a: 15, b: 20, level: L }]), [[9.8, 0], [10.4, -14], [20, -14], [20.6, 0]]);
  // A line shorter than the overlap: a shallow V, never a jump, never below the dip.
  var v = P.plan({ regions: [{ a: 10, b: 10.2, level: L }], music: [] }).curve;
  for (var t = 9; t < 12; t += 0.01) { var x = P.valueAt(v, t); assert.ok(x >= L - 1e-6 && x <= P.UP + 1e-6); }
  for (var i = 1; i < v.length; i++) assert.ok(v[i][0] > v[i - 1][0]);
  // Setting: 0 is the old timing; 0.6 starts the fade exactly at the line.
  assert.deepEqual(keys([{ a: 10, b: 14, level: L }], { into: 0 }), [[9.4, 0], [10, -14], [14, -14], [14.6, 0]]);
  assert.deepEqual(keys([{ a: 10, b: 14, level: L }], { into: 0.6 }), [[10, 0], [10.6, -14], [14, -14], [14.6, 0]]);
  // Fade up: starts as the line ends (UP_DELAY 0); the setting adds a wait.
  assert.equal(P.UP_DELAY, 0);
  assert.deepEqual(keys([{ a: 10, b: 14, level: L }], { delay: 0.3 }), [[9.8, 0], [10.4, -14], [14.3, -14], [14.9, 0]]);
});
test("music clip gain: Volume carries the difference to the -6 dB total; +15 dB is the ceiling", function () {
  var r = P.plan({ into: 0, delay: 0.1, regions: [], music: [{ key: "a", start: 0, end: 10, gainDb: -10 }, { key: "b", start: 0, end: 10, gainDb: -30 }, { key: "c", start: 0, end: 10, gainDb: null }] });
  assert.equal(r.clips[0].static, 4); assert.equal(r.clips[0].ducked, false);
  assert.equal(r.clips[1].static, 15); assert.equal(r.clips[1].clamped, 2);
  assert.equal(r.clips[2].static, -6); assert.equal(r.clips[2].gainKnown, false);
});
test("keys: two per dip edge, none in holds, edge keys only when a clip starts or ends mid-ramp", function () {
  // Busy dialogue: overlapping regions, a lighter duck inside, short gaps (held down), a long gap.
  var regions = [{ a: 10, b: 14, level: -18 }, { a: 13, b: 20, level: -18 }, { a: 21, b: 22, level: -18 }, { a: 15, b: 16, level: -11 },
    { a: 30, b: 40, level: -11 }, { a: 41, b: 45, level: -11 }, { a: 60, b: 61, level: -18 }];
  var r = P.plan({ into: 0, delay: 0.1, regions: regions, music: [{ key: "a", start: 0, end: 50, gainDb: -6 }, { key: "b", start: 50, end: 60.5, gainDb: -6 }, { key: "c", start: 70, end: 90, gainDb: -6 }] });
  // Edges: -6 -> -18 (9-10), -18 -> -6 (22.1-23.6), -6 -> -11 (29-30), -11 -> -6 (45.1-46.6), -6 -> -18 (59-60), up (61.1-62.6).
  var edges = 0;
  for (var i = 1; i < r.curve.length; i++) {
    var p = r.curve[i - 1], q = r.curve[i];
    if (Math.abs(q[1] - p[1]) < 0.05) continue;
    edges++;
  }
  assert.equal(edges, 6, JSON.stringify(r.curve));
  assert.equal(r.curve.length, 2 + 2 * 6, JSON.stringify(r.curve)); // two per edge, plus the curve's own first and last point
  // No key sits in a hold: every inner key has a slope on at least one side.
  for (i = 1; i + 1 < r.curve.length; i++)
    assert.ok(Math.abs(r.curve[i][1] - r.curve[i - 1][1]) >= 0.05 || Math.abs(r.curve[i + 1][1] - r.curve[i][1]) >= 0.05, "key in a hold at " + r.curve[i][0]);
  var a = r.clips[0].keys, b = r.clips[1].keys, c = r.clips[2];
  assert.equal(a.length, 8, JSON.stringify(a)); // 4 edges inside clip a, no edge keys
  assert.equal(b.length, 2, JSON.stringify(b)); // the 59-60 ramp only: starts in the up hold, ends in the dip
  assert.equal(c.static, 0); assert.equal(c.keys.length, 0); // nothing under clip c
});
test("a clip that starts mid-ramp gets one key on its first frame, with the ramp's value there", function () {
  var r = P.plan({ into: 0, delay: 0.1, regions: [{ a: 20, b: 25, level: P.FULL }], music: [{ key: "m", start: 19.7, end: 40, gainDb: -6 }] });
  var k = r.clips[0].keys.map(function (x) { return [x.t, x.db]; });
  assert.deepEqual(k[0], [19.7, -7]);
  assert.equal(k.length, 4, JSON.stringify(k)); // edge key, bottom of the down ramp, two up-ramp keys
});
test("track roles: NAT found by name wherever it is; Commentator / IV exactly like every other dialogue track", function () {
  var rl = P.roles([{ index: 0, name: "Audio 1" }, { index: 4, name: "Commentator 1" }, { index: 9, name: "Tahnee 1 (Home) " }, { index: 14, name: "Orbea IV " },
    { index: 15, name: "Dialogue" }, { index: 16, name: "NAT + Dialogue" }, { index: 17, name: "Audio 9" }], "A1-A4", "A5-A17");
  assert.deepEqual(rl.map(function (r) { return String(r.role); }), ["music", "dialogue", "dialogue", "dialogue", "dialogue", "nat", "null"]);
  // No special case left: a Commentator, IV and plain dialogue track give the same role record.
  assert.deepEqual(Object.keys(rl[1]).sort(), Object.keys(rl[2]).sort());
  assert.equal(P.isLight, undefined); assert.equal(P.LIGHT, undefined);
  var same = P.regionsFrom({ clips: [{ track: 4, start: 1, end: 2, name: "c" }, { track: 9, start: 3, end: 4, name: "t" }, { track: 14, start: 5, end: 6, name: "o" }, { track: 15, start: 7, end: 8, name: "d" }] }, rl, {});
  assert.deepEqual(same.map(function (x) { return x.level; }), [P.FULL, P.FULL, P.FULL, P.FULL]);
  // Ep 2 regression (12 Dec): KAOS EOY IV on A5 "Commentator 1" got -11 and the music sounded up.
  var g = P.regionsFrom({ clips: [{ track: 4, start: 168.88, end: 174.28, name: "KAOS EOY IV", key: "k" }] }, rl, {});
  assert.deepEqual(g.map(function (x) { return x.level; }), [P.FULL]);
});
test("regions: muted dialogue tracks and disabled clips are left out", function () {
  var scan = { clips: [{ track: 4, start: 1, end: 2, name: "a" }, { track: 5, start: 3, end: 4, name: "b" }, { track: 4, start: 5, end: 6, name: "c", disabled: true }, { track: 16, key: "16:1", start: 8, end: 12, name: "nat" }] };
  var rl = P.roles([{ index: 4, name: "Tony" }, { index: 5, name: "Chris", muted: true }, { index: 16, name: "NAT" }]);
  var r = P.regionsFrom(scan, rl, { "16:1": [[9, 10]] });
  assert.deepEqual(r.map(function (x) { return [x.a, x.b, x.level]; }), [[1, 2, -20], [9, 10, -20]]);
});

// Lee's screenshot (12 Dec, the eased version): keys strung along a flat hold. A hold that runs
// across several dialogue clips, short NAT speech gaps and a music clip edit must carry no keys.
test("Lee's 12 Dec screenshot: a hold across several dialogue clips, NAT gaps and a music edit has no keys in it", function () {
  var regions = [{ a: 10, b: 14, level: -18 }, { a: 14, b: 18.5, level: -18 }, { a: 20, b: 23, level: -18 }, // clips back to back, a 1.5 s gap
    { a: 24.2, b: 25, level: -18 }, { a: 26.1, b: 27, level: -18 }, { a: 28, b: 31, level: -18 }, // NAT speech with short gaps
    { a: 29, b: 40, level: -18 }];
  // Short gap rise off (bump 0): the 1.5 s gap would otherwise get its 7 dB rise (21:13 rule, tested above).
  var r = P.plan({ into: 0, delay: 0.1, regions: regions, bump: 0, music: [{ key: "a", start: 0, end: 30, gainDb: -6 }, { key: "b", start: 30, end: 60, gainDb: -6 }] });
  // One dip: down 9.4-10, hold 10-40.1, up 40.1-40.7. Clip a: 2 keys (the down ramp). Clip b: 2 keys (the up ramp).
  assert.deepEqual(r.clips[0].keys.map(function (k) { return [k.t, k.db]; }), [[9.4, 0], [10, -12]]);
  assert.deepEqual(r.clips[1].keys.map(function (k) { return [k.t, k.db]; }), [[40.1, -12], [40.7, 0]]);
  // No key anywhere whose neighbours both hold its value (no key in a hold, no duplicates).
  r.clips.forEach(function (c) {
    for (var i = 1; i + 1 < c.keys.length; i++) assert.ok(!(c.keys[i - 1].db === c.keys[i].db && c.keys[i + 1].db === c.keys[i].db), JSON.stringify(c.keys));
    for (var j = 1; j < c.keys.length; j++) assert.ok(c.keys[j].t > c.keys[j - 1].t);
  });
});

test("In to Out: clips outside are left out, clips crossing an edge hold their old level outside it", function () {
  var range = { a: 20, b: 60 };
  assert.equal(P.overlaps({ start: 0, end: 15 }, range), false);
  assert.equal(P.overlaps({ start: 60, end: 70 }, range), false); // starts on Out: nothing inside
  assert.equal(P.overlaps({ start: 15, end: 30 }, range), true);
  assert.equal(P.crosses({ start: 15, end: 30 }, range, 0.04), true);
  assert.equal(P.crosses({ start: 30, end: 50 }, range, 0.04), false);
  // Clip 15-30 at Volume 0 dB static, a dip 22-26 at -12 Volume: old level at 20, a 0.5 s blend only if it differs.
  var pc = { start: 15, end: 30, static: null, keys: [{ t: 21, db: 0 }, { t: 22, db: -12 }, { t: 26.1, db: -12 }, { t: 27.6, db: 0 }] };
  var e = P.edgeKeys(pc, [[15, 0]], range, 0.04);
  assert.deepEqual(e.range, [20, 29.96]);
  assert.deepEqual(e.keys.map(function (k) { return [k.t, k.db, !!k.hold]; }), [[20, 0, true], [21, 0, false], [22, -12, false], [26.1, -12, false], [27.6, 0, false]]);
  // Old level -3 dB (Lee's keys): edge key holds -3, then 0.5 s to the new curve.
  var e2 = P.edgeKeys(pc, [[16, -3], [18, -3]], range, 0.04);
  assert.deepEqual(e2.keys.slice(0, 2).map(function (k) { return [k.t, k.db]; }), [[20, -3], [20.5, 0]]);
  // Crossing Out: last key on Out holds the old level.
  var pc3 = { start: 50, end: 70, static: null, keys: [{ t: 55, db: 0 }, { t: 56, db: -12 }, { t: 58, db: -12 }, { t: 59.5, db: 0 }] };
  var e3 = P.edgeKeys(pc3, [[50, 2]], range, 0.04);
  assert.deepEqual(e3.keys[e3.keys.length - 1], { t: 60, db: 2, hold: true });
  assert.deepEqual(e3.keys[e3.keys.length - 2], { t: 59.5, db: 0 });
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
  // Regions: commentator 5-9, NAT speech ~20-21.4 and Tony 50-55 all at -20 total (Volume -14 on -6 gain); muted Chris left out.
  var levels = rep.stretches.map(function (s) { return s.level; });
  assert.deepEqual(levels, [-20, -20, -20]);
  assert.ok(!rep.regions.some(function (x) { return /chris/.test(x.why); }));
  // The copy's music-a (gain -10, the QE write ignored): Volume keys = total + 10, i.e. +4 up, -10 under the commentator and NAT alike.
  var ca = copy.audioTracks[0].clips[0]._level, vals = ca._keys.map(function (k) { return Math.round((20 * Math.log10(k.v) + 15) * 100) / 100; });
  assert.equal(ca._tv, true);
  assert.equal(vals[0], 4); assert.ok(vals.indexOf(-1) < 0, String(vals)); assert.ok(vals.indexOf(-10) >= 0, String(vals)); assert.equal(vals[vals.length - 1], 4);
  // music-b's old keys are gone; its new ones are relative to its in point (0) and start (40).
  var cb = copy.audioTracks[0].clips[1]._level;
  assert.ok(!cb._keys.some(function (k) { return k.v === 0.1 || k.v === 0.02; }), JSON.stringify(cb._keys));
  assert.ok(h.P.mutations.indexOf("timeVarying music-b.wav false") >= 0);
  console.log("summary: " + r.summary);
  assert.match(r.summary, /under dialogue the music Volume dips to -14 dB \(-20 dB in total; on clips whose gain could not be set Volume carries the difference, so they reach -20 dB too\) with 0\.6 s \/ 0\.6 s fades \(fully down 0\.4 s into each line\)/);
  assert.ok(cb._keys.some(function (k) { return Math.abs(k.t - (50.4 - 40)) < 0.02; }), JSON.stringify(cb._keys)); // ducked by Tony at 50 s: fully down 0.4 s in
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
  assert.equal(vals[0], 0); assert.ok(vals.indexOf(-5) < 0, String(vals)); assert.ok(vals.indexOf(-14) >= 0, String(vals));
  assert.equal(h.P.main.audioTracks[0].clips[0]._gain, -10);
});

function inOutLayout() {
  return [
    { name: "Audio 1", clips: [{ name: "m-before.wav", start: 0, end: 15, gain: -6 }, { name: "m-crossIn.wav", start: 15, end: 30, gain: -6 },
      { name: "m-inside.wav", start: 30, end: 50, gain: -10 }, { name: "m-crossOut.wav", start: 50, end: 70, gain: -6, volume: 2 }, { name: "m-after.wav", start: 75, end: 90, gain: -6 }] },
    { name: "Audio 2", clips: [] }, { name: "Audio 3", clips: [] }, { name: "Audio 4", clips: [] },
    { name: "Tony", clips: [{ name: "d-before.wav", start: 5, end: 10 }, { name: "d-in1.wav", start: 22, end: 26 }, { name: "d-in2.wav", start: 40, end: 45 }, { name: "d-after.wav", start: 62, end: 66 }] }];
}
function dbOf(v) { return Math.round((20 * Math.log10(v) + 15) * 100) / 100; }

test("end to end, In to Out only: nothing outside In-Out changes; edges hold the old level", async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck io "));
  var h = F.load({ name: "Ep 2", layout: inOutLayout(), inOut: [20, 60] });
  // Lee's own keys on the clip crossing In: one before In (16 s), one inside (25 s).
  var orig = h.P.main.audioTracks[0].clips;
  orig[1]._level.setKeys([[1, 0.1], [10, 0.05]]); // media time = seconds into the clip (in point 0)
  // The copy is made from this; take what the copy's clips look like before the run.
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({ inOut: true, dialogueTracks: "A5" });
  assert.equal(r.ok, true, r.error);
  var copy = h.P.project.activeSequence, cl = copy.audioTracks[0].clips;
  assert.equal(copy.name, "Ep 2 TOOLKIT COPY");
  assert.deepEqual(r.details.range, { a: 20, b: 60 });
  assert.equal(r.details.musicClips, 3);
  // Outside: untouched (no change of any kind recorded on them).
  ["m-before.wav", "m-after.wav"].forEach(function (n) { assert.ok(!h.P.mutations.some(function (m) { return m.indexOf(n) >= 0; }), n + ": " + h.P.mutations.join(", ")); });
  assert.equal(cl[0]._level._tv, false); assert.equal(cl[4]._level._tv, false);
  // Crossing In: Lee's key before In kept exactly, the level up to In exactly as it was.
  var a = cl[1]._level, oldAt = function (x) { return 0.1 + (0.05 - 0.1) * (x - 1) / 9; };
  assert.deepEqual(a._keys[0], { t: 1, v: 0.1 });
  for (var x = 0; x <= 5; x += 0.25) near(a.getValueAtTime({ seconds: x }), x <= 1 ? 0.1 : oldAt(x), 1e-9, "crossIn media " + x);
  assert.ok(!a._keys.some(function (k) { return Math.abs(k.t - 10) < 1e-6 && k.v === 0.05; }), "Lee's key inside the range replaced");
  // ... and inside, the dip under Tony 22-26 (Volume -14 dB with gain -6: total -20).
  near(dbOf(a.getValueAtTime({ seconds: 24 - 15 })), -14, 0.01);
  // Crossing In keeps its gain (nothing outside may move); only the inside clip had a gain write tried.
  assert.deepEqual(h.P.mutations.filter(function (m) { return /^staticClipGain/.test(m); }), ["staticClipGain m-inside.wav -6"]);
  // Crossing Out (static +2 dB): from Out on still +2 dB, and a key on Out holds it.
  var o = cl[3]._level;
  assert.equal(o._tv, true);
  for (var y = 10; y <= 20; y += 0.5) near(dbOf(o.getValueAtTime({ seconds: y })), 2, 0.001, "crossOut media " + y);
  assert.ok(o._keys.some(function (k) { return Math.abs(k.t - 10) < 1e-6; }));
  // d-after (62-66) is outside: its down ramp (61-62) is past Out, so it does not touch the copy.
  // Inside clip: dip under Tony 40-45 (Volume -10 dB: gain stays -10 in the fake, total -20).
  var vals = cl[2]._level._keys.map(function (k) { return dbOf(k.v); });
  assert.ok(vals.indexOf(-10) >= 0, String(vals));
  assert.match(r.summary, /between In 0:00:20\.0 and Out 0:01:00\.0/);
  // Original untouched.
  assert.equal(h.P.main.audioTracks[0].clips[3]._level._tv, false);
  assert.deepEqual(orig[1]._level._keys, [{ t: 1, v: 0.1 }, { t: 10, v: 0.05 }]);
});

test("In to Out only with no In or Out marked: stops before changing anything", async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck io "));
  var h = F.load({ name: "Ep 2", layout: inOutLayout() });
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({ inOut: true, dialogueTracks: "A5" });
  assert.equal(r.ok, false);
  assert.match(r.error, /no In or Out point is marked/);
  assert.ok(!h.P.mutations.some(function (m) { return /^clone/.test(m); }), "no copy made");
  assert.ok(!h.P.mutations.some(function (m) { return /setValue|addKey|removeKey|staticClipGain|timeVarying/.test(m); }), h.P.mutations.join(", "));
});

test("a setting it cannot read stops before anything changes", async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck "));
  var h = F.load({ name: "Ep 1", layout: [{ name: "Audio 1", clips: [{ name: "m.wav", start: 0, end: 5 }] }] });
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({ dipDb: "loud" });
  assert.equal(r.ok, false); assert.match(r.error, /Music under dialogue "loud" not understood/);
  var r2 = await p.mod.actions.run({ upRamp: "9" });
  assert.equal(r2.ok, false); assert.match(r2.error, /Fade up "9" not understood/);
  assert.deepEqual(h.P.mutations, []);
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

// ---- NAT clips whose files ffmpeg can't read (Lee, 15 Dec 2026: no dip at 23:00 under five RED
// .R3D NAT clips; the run said "6 piece(s) without a media file left out" and ducked nothing).
var TONY_WAV = "/Volumes/ampdata/Peny/2026/Bike/FMD/How We Roll/Footage/Korea/SeoulRace/Rushes/Day2_290426 /WirlessMic_290426/00067_TONY_IVSEOUL_Wireless_PRO.wav";
var HAVE_TONY = !!FFMPEG && fs.existsSync(TONY_WAV);
function pcm48(file, from, secs) {
  var raw = require("child_process").execFileSync(FFMPEG, ["-v", "error", "-ss", String(from), "-t", String(secs), "-i", file, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
  return new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4).slice();
}
function writeWav16(file, x, sr) {
  var b = Buffer.alloc(44 + x.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(x.length * 2, 40);
  for (var i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}
// The fake's render: every unmuted track's clips that carry _pcm (48 kHz from the clip's start), In to Out.
function renderer(opts) {
  return function (s, out) {
    var a = s._in, b = s._out, n = Math.round((b - a) * 48000), x = new Float32Array(n), seed = 7;
    // opts.silent: media offline in Premiere too, so the render is pure silence.
    if (!opts.silent) for (var i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; x[i] = (seed / 2147483648 - 0.5) * 0.002; } // room tone
    if (!opts.silent) for (var t = 0; t < s.audioTracks.numTracks; t++) {
      var tr = s.audioTracks[t];
      if (tr._muted) continue;
      for (var c = 0; c < tr.clips.numItems; c++) {
        var it = tr.clips[c], src = opts.pcm[it.name];
        if (!src) continue;
        var off = Math.round((it.start.seconds - a) * 48000);
        for (var k = 0; k < src.length; k++) if (off + k >= 0 && off + k < n) x[off + k] += src[k];
      }
    }
    if (opts.seen) opts.seen.push({ a: a, b: b, unmuted: [].filter.call(s.audioTracks, function (tr) { return !tr._muted; }).map(function (tr) { return tr.name; }) });
    writeWav16(out, x, 48000);
  };
}
function redLayout(tmp) {
  var r3d = path.join(tmp, "A011_A395_0309YF_001.R3D");
  fs.writeFileSync(r3d, Buffer.from("RED2 not audio ffmpeg can read".repeat(200)));
  var L = [{ name: "Audio 1", clips: [{ name: "BalloonPlanet.wav", start: 0, end: 60, gain: -6 }] }];
  for (var i = 2; i <= 16; i++) L.push({ name: "Audio " + i, clips: [] });
  L.push({ name: "NAT + Dialogue", clips: [{ name: "red-nat.R3D", start: 20, end: 28, "in": 5, gain: 0, media: r3d }] });
  return L;
}
async function redRun(o) {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck red "));
  var speech = pcm48(TONY_WAV, 241.48, 7.48), seen = [];
  var pcm = { "red-nat.R3D": new Float32Array(Math.round(8 * 48000)) };
  pcm["red-nat.R3D"].set(speech.subarray(0, Math.min(speech.length, pcm["red-nat.R3D"].length)), Math.round(0.3 * 48000));
  var h = F.load({ name: "Ep 3", layout: redLayout(tmp), ame: o.ame, render: renderer({ pcm: pcm, silent: o.silent, seen: seen }) });
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({ dialogueTracks: "A5-A17", musicTracks: "A1", ame: o.noAme ? false : undefined });
  return { r: r, h: h, seen: seen, copy: h.P.project.activeSequence };
}

test("NAT clip ffmpeg can't read (RED .R3D): speech found in a Premiere render of the NAT track, music dips under it, mutes and In/Out put back", { skip: !HAVE_TONY ? "speech source or ffmpeg not here" : false }, async function () {
  var x = await redRun({});
  assert.equal(x.r.ok, true, x.r.error);
  // Rendered once, NAT track only, 10 s either side of the clip.
  assert.equal(x.seen.length, 1); assert.deepEqual(x.seen[0].unmuted, ["NAT + Dialogue"]);
  near(x.seen[0].a, 10, 0.01); near(x.seen[0].b, 38, 0.01);
  // Mutes and In/Out back as they were on the copy.
  assert.ok(![].some.call(x.copy.audioTracks, function (t) { return t._muted; }));
  assert.equal(x.copy._in, 0); assert.equal(x.copy._out, 0);
  // The music on the copy is down (-14 Volume) under the speech, up (0) well before it.
  var lv = x.copy.audioTracks[0].clips[0]._level;
  // Tony's lines at 20.5-23.4 and 26-27.8 (a 2.6 s pause between: the short-gap rise).
  near(dbOf(lv.getValueAtTime({ seconds: 21.5 })), -14, 0.01); near(dbOf(lv.getValueAtTime({ seconds: 27 })), -14, 0.01);
  near(dbOf(lv.getValueAtTime({ seconds: 24.5 })), -7, 0.01);
  near(dbOf(lv.getValueAtTime({ seconds: 5 })), 0, 0.01);
  assert.match(x.r.summary, /1 clip\(s\) whose file can't be read: 1 read from a render of the NAT tracks/);
  assert.doesNotMatch(x.r.summary, /still unreadable/);
});

test("NAT render through Media Encoder when it is there; Premiere render when it fails", { skip: !HAVE_TONY ? "speech source or ffmpeg not here" : false }, async function () {
  var a = await redRun({ ame: true });
  assert.equal(a.r.ok, true, a.r.error);
  assert.ok(a.h.P.mutations.some(function (m) { return /^ame /.test(m); }));
  assert.ok(!a.h.P.mutations.some(function (m) { return /^export /.test(m); }));
  near(dbOf(a.copy.audioTracks[0].clips[0]._level.getValueAtTime({ seconds: 21.5 })), -14, 0.01);
  var b = await redRun({ ame: "fail" });
  assert.equal(b.r.ok, true, b.r.error);
  assert.ok(b.h.P.mutations.some(function (m) { return /^export /.test(m); }), "fell back to Premiere");
  near(dbOf(b.copy.audioTracks[0].clips[0]._level.getValueAtTime({ seconds: 21.5 })), -14, 0.01);
  assert.ok(![].some.call(b.copy.audioTracks, function (t) { return t._muted; }));
});

test("NAT clip unreadable and silent in the render (offline): the music dips under the whole clip and the summary says where", { skip: !FFMPEG ? "ffmpeg not here" : false }, async function () {
  var x = await redRun({ silent: true, noAme: true });
  assert.equal(x.r.ok, true, x.r.error);
  var lv = x.copy.audioTracks[0].clips[0]._level;
  [20.5, 24, 27.5].forEach(function (s) { near(dbOf(lv.getValueAtTime({ seconds: s })), -14, 0.01, "at " + s); });
  near(dbOf(lv.getValueAtTime({ seconds: 5 })), 0, 0.01);
  assert.match(x.r.summary, /1 still unreadable, so the music dips under the whole clip \(0:00:20\.0\)/);
});

test("a muted dialogue track with clips is named in the summary (its lines get no dip); the self-check finds no holes", async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck muted "));
  var L = [{ name: "Audio 1", clips: [{ name: "Song.wav", start: 0, end: 60, gain: -6 }] }];
  for (var i = 2; i <= 4; i++) L.push({ name: "Audio " + i, clips: [] });
  L.push({ name: "Tony", clips: [{ name: "tony.wav", start: 10, end: 20, gain: 0 }] });
  L.push({ name: "Laura", muted: true, clips: [{ name: "laura.wav", start: 30, end: 40, gain: 0 }] });
  var h = F.load({ name: "Ep 3", layout: L });
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({ dialogueTracks: "A5-A6", musicTracks: "A1" });
  assert.equal(r.ok, true, r.error);
  assert.match(r.summary, /A6 Laura muted: no dips under it/);
  assert.doesNotMatch(r.summary, /CHECK: the music is not fully down/);
  var lv = h.P.project.activeSequence.audioTracks[0].clips[0]._level;
  near(dbOf(lv.getValueAtTime({ seconds: 15 })), -14, 0.01);
  near(dbOf(lv.getValueAtTime({ seconds: 35 })), 0, 0.01);
});

// Review, 15 Dec 2026: a NAT nest holding a nest could not be followed to its files, so its speech
// was never heard and the music played full over it. It is rendered from Premiere now.
test("NAT nest with a nest inside: rendered from Premiere, music dips under its speech", { skip: !HAVE_TONY ? "speech source or ffmpeg not here" : false }, async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck nest "));
  var deep = { name: "Deep", layout: [{ name: "Audio 1", clips: [{ name: "inner.wav", start: 0, end: 8 }] }] };
  var natNest = { name: "NAT nest", layout: [{ name: "Audio 1", clips: [{ name: "deep-clip", start: 0, end: 8, get nest() { return deep.seq; } }] }] };
  var L = [{ name: "Audio 1", clips: [{ name: "Song.wav", start: 0, end: 60, gain: -6 }] }];
  for (var i = 2; i <= 16; i++) L.push({ name: "Audio " + i, clips: [] });
  L.push({ name: "NAT + Dialogue", clips: [{ name: "nat-nest", start: 20, end: 28, get nest() { return natNest.seq; } }] });
  var speech = pcm48(TONY_WAV, 241.48, 7.48), pcm = { "nat-nest": new Float32Array(Math.round(8 * 48000)) };
  pcm["nat-nest"].set(speech.subarray(0, Math.min(speech.length, pcm["nat-nest"].length)), Math.round(0.3 * 48000));
  var seen = [], h = F.load({ name: "Ep 3", layout: L, nested: [deep, natNest], render: renderer({ pcm: pcm, seen: seen }) });
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({ dialogueTracks: "A5-A17", musicTracks: "A1", ame: false });
  assert.equal(r.ok, true, r.error);
  assert.equal(seen.length, 1, "rendered once");
  var lv = h.P.project.activeSequence.audioTracks[0].clips[0]._level;
  near(dbOf(lv.getValueAtTime({ seconds: 21.5 })), -14, 0.01);
  near(dbOf(lv.getValueAtTime({ seconds: 5 })), 0, 0.01);
});

test("Premiere render that can't put the mutes back stops the run (nothing more changed)", { skip: !FFMPEG ? "ffmpeg not here" : false }, async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "music duck stuck "));
  var base = renderer({ pcm: {} });
  var h = F.load({ name: "Ep 3", layout: redLayout(tmp), render: function (s, out) { base(s, out); s.audioTracks[0].setMute = function () {}; } });
  var p = panelWith(h, tmp);
  var r = await p.mod.actions.run({ dialogueTracks: "A5-A17", musicTracks: "A1", ame: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /mutes were not restored/);
  assert.ok(!h.P.mutations.some(function (m) { return /^addKey|^setValue|^staticClipGain|^timeVarying|^removeKey/.test(m); }), "no music changed: " + h.P.mutations.join(", "));
});

// Lee, 16 Dec 2026: "The Dip back up outside of dialogue seems to be rising up from the end of
// the clip again". His hand-fixed rises (Ep 4 Build V3, before 0:01:59) start where the speech
// stops, not at the clip end after its room-tone tail. Dialogue regions now end at the last word.
test("regions: a dialogue line's dip ends at its last word when known; unknown or odd ends keep the whole clip", function () {
  var scan = { clips: [{ track: 4, key: "4:a", start: 84, end: 89.32, name: "a" }, { track: 4, key: "4:b", start: 93.28, end: 95.24, name: "b" },
    { track: 4, key: "4:c", start: 100, end: 102, name: "c" }, { track: 4, key: "4:d", start: 110, end: 112, name: "d" }] };
  var rl = P.roles([{ index: 4, name: "Tony" }]);
  var r = P.regionsFrom(scan, rl, {}, { full: -16, ends: { "4:a": 89.0, "4:b": 94.88, "4:c": 100.1, "4:d": 112.5 } });
  assert.deepEqual(r.map(function (x) { return [x.a, x.b]; }), [[84, 89.0], [93.28, 94.88], [100, 102], [110, 112]]);
  assert.match(r[0].why, /to its last word/);
  assert.deepEqual(P.regionsFrom(scan, rl, {}, { full: -16 }).map(function (x) { return x.b; }), [89.32, 95.24, 102, 112]);
});

test("rise starts after the last word (+ the up delay), not after the clip's room-tone tail", function () {
  var scan = { clips: [{ track: 4, key: "4:a", start: 10, end: 15, name: "a" }] }, rl = P.roles([{ index: 4, name: "Tony" }]);
  // Lee's settings (16 Dec): up ramp 0.3 s, starting 0.2 s after the speech.
  var regs = P.regionsFrom(scan, rl, {}, { full: P.FULL, ends: { "4:a": 13.2 } });
  var r = P.plan({ into: 0, delay: 0.2, upRamp: 0.3, regions: regs, music: [{ key: "m", start: 0, end: 60, gainDb: -6 }] });
  var k = r.clips[0].keys.map(function (x) { return [x.t, x.db]; });
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 13.4) < 0.02 && x[1] === -14; }), JSON.stringify(k));
  assert.ok(k.some(function (x) { return Math.abs(x[0] - 13.7) < 0.02 && x[1] === 0; }), JSON.stringify(k));
  near(P.valueAt(r.curve, 14.5), -6); // music fully back up before the clip's tail ends at 15
});

// detect.py "ends" on made-up audio: 3 s of syllable-like noise at about -20 dBFS, then 2 s of
// room tone at -60 dBFS. The last word ends at 3.0 s; the clip at 5.0 s.
var PY = ["python3", "/usr/bin/python3", "/usr/local/bin/python3", "/opt/homebrew/bin/python3"].filter(function (p) {
  try { return cp.spawnSync(p, ["-c", "import numpy"]).status === 0; } catch (e) { return false; }
})[0];
var FF_ANY = FFMPEG || (cp.spawnSync("ffmpeg", ["-version"]).status === 0 ? "ffmpeg" : null);
function fakeLine(file, speech, total, roomOnly) {
  var py = "import numpy as np,wave,sys\nsr=48000;n=int(" + total + "*sr);r=np.random.default_rng(1)\n" +
    "x=r.standard_normal(n)*10**(-60/20)\nt=np.arange(n)/sr\n" +
    (roomOnly ? "" : "s=t<" + speech + ";x[s]+=r.standard_normal(s.sum())*10**(-20/20)*(0.55+0.45*np.sin(2*np.pi*4*t[s]))\n") +
    "w=wave.open(sys.argv[1],'wb');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr);w.writeframes((np.clip(x,-1,1)*32767).astype('<i2').tobytes());w.close()\n";
  var r = cp.spawnSync(PY, ["-c", py, file]); if (r.status) throw new Error(String(r.stderr));
}
test("detect.py ends: last word found under a room-tone tail; no speech or no file -> left to the whole clip", { skip: !PY || !FF_ANY ? "python3+numpy or ffmpeg not here" : false }, function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-ends-")), a = path.join(dir, "line.wav"), b = path.join(dir, "room.wav");
  fakeLine(a, 3.0, 5.0); fakeLine(b, 0, 5.0, true);
  var job = { mode: "ends", ffmpeg: FF_ANY, clips: [
    { id: "line", start: 20, end: 25, gainDb: 0, pieces: [{ media: a, "in": 0, start: 20, end: 25, speed: 1 }] },
    { id: "offset", start: 40, end: 43, gainDb: -6, volume: [[40, 0], [43, 0]], pieces: [{ media: a, "in": 1, start: 40, end: 43, speed: 1 }] },
    { id: "room", start: 30, end: 35, gainDb: 0, pieces: [{ media: b, "in": 0, start: 30, end: 35, speed: 1 }] },
    { id: "gone", start: 50, end: 52, pieces: [{ media: path.join(dir, "nope.wav"), "in": 0, start: 50, end: 52, speed: 1 }] }] };
  var r = cp.spawnSync(PY, ["-B", path.join(SKILL, "detect.py")], { input: JSON.stringify(job) });
  assert.equal(r.status, 0, String(r.stderr));
  var o = JSON.parse(String(r.stdout));
  near(o.ends.line, 23.0, 0.15, "line"); near(o.ends.offset, 42.0, 0.15, "in point 1 s");
  assert.equal(o.ends.room, null);
  assert.ok(o.missing.some(function (m) { return m.id === "gone"; }));
});
