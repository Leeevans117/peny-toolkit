// T.qeAudioItem / T.qeAudioIndex (core/core.jsx), 20 Dec 2026: on Lee's Ep 4 V5 LEE SOUND copy
// QE showed no clip at the DOM track number + start for A6-A19, so Level Dialogue's Hard Limiter
// adds all failed ("QE item not found"). The lookup now falls back to every QE audio track.
//   node --test tools/qe-lookup-test/qe-lookup.test.js
var test = require("node:test"), assert = require("node:assert/strict");
var fs = require("fs"), path = require("path"), vm = require("vm");
var ROOT = path.join(__dirname, "..", "..");
var TPS = 254016000000;
function tm(s) { return { seconds: s, ticks: String(Math.round(s * TPS)) }; }
function clip(name, a, b) { return { name: name, start: tm(a), end: tm(b) }; }
function load() {
  var ctx = { $: { writeln: function () {}, sleep: function () {} }, File: function () { return { open: function () { return false; } }; } };
  ctx.$.global = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "core", "core.jsx"), "utf-8"), ctx);
  return ctx.PenyToolkit;
}
// QE sequence whose track q holds `tracks[q]` (list of clips); getAudioTrackAt past the end throws.
function qeSeq(tracks, withCount) {
  var s = { reads: 0, getAudioTrackAt: function (q) {
    if (q >= tracks.length) throw new Error("no track " + q);
    var cl = tracks[q];
    return { numItems: cl.length * 2, getItemAt: function (i) {
      s.reads++;
      if (i % 2 === 0) return { type: "Empty", start: tm(0), end: tm(0), name: "" };
      var c = cl[(i - 1) / 2];
      return { type: "Clip", start: c.start, end: c.end, name: c.name, _c: c };
    } };
  } };
  if (withCount) s.numAudioTracks = tracks.length;
  return s;
}
var T = load();

test("same track number: found there, not moved", function () {
  var c = clip("a.wav", 1, 2), qs = qeSeq([[], [c]]);
  var r = T.qeAudioItem(qs, 1, c, null);
  assert.equal(r.item._c, c); assert.equal(r.track, 1); assert.equal(r.moved, false);
});

test("Lee's case: QE has the clip one track further on; without the index it fails, with it it is found", function () {
  var c = clip("00140_Wireless_PRO.WAV", 669.68, 673.32);
  // DOM A6 (index 5) = QE index 6; QE index 5 holds another track's clip at a different time.
  var tracks = [[], [], [], [], [], [clip("x.wav", 10, 11)], [c], []];
  [true, false].forEach(function (withCount) {
    var qs = qeSeq(tracks, withCount);
    assert.match(T.qeAudioItem(qs, 5, c, null).error, /QE item not found/);
    var r = T.qeAudioItem(qs, 5, c, T.qeAudioIndex(qs, 7));
    assert.equal(r.item._c, c); assert.equal(r.track, 6); assert.equal(r.moved, true);
  });
});

test("same start on another track but a different end: not taken", function () {
  var c = clip("a.wav", 5, 9), qs = qeSeq([[], [clip("a.wav", 5, 7)]]);
  var r = T.qeAudioItem(qs, 0, c, T.qeAudioIndex(qs, 2));
  assert.match(r.error, /not found on any QE audio track/);
});

test("two fits elsewhere: the one with the same name; two with the same name: none (never guesses)", function () {
  var c = clip("lav.wav", 3, 4);
  var qs = qeSeq([[], [clip("cam.wav", 3, 4)], [clip("lav.wav", 3, 4)]]);
  var r = T.qeAudioItem(qs, 0, c, T.qeAudioIndex(qs, 3));
  assert.equal(r.track, 2);
  var qs2 = qeSeq([[], [clip("lav.wav", 3, 4)], [clip("lav.wav", 3, 4)]]);
  assert.match(T.qeAudioItem(qs2, 0, c, T.qeAudioIndex(qs2, 3)).error, /2 QE clips fit, none for sure/);
});

test("two clips at the same start on the right track: the one with the same name", function () {
  var c = clip("b.wav", 2, 3), qs = qeSeq([[clip("a.wav", 2, 3), c]]);
  assert.equal(T.qeAudioItem(qs, 0, c, null).item._c, c);
});

function code(src) { return src.split("\n").map(function (l) { return l.replace(/^\s*\/\/.*$/, ""); }).join("\n"); }
test("Level Dialogue and Sound Pass premiere.jsx use the lookup and stay ES3", function () {
  ["level-dialogue", "sound-pass"].forEach(function (k) {
    var src = code(fs.readFileSync(path.join(ROOT, "skills", k, "premiere.jsx"), "utf-8"));
    assert.match(src, /T\.qeAudioItem\(/, k);
    assert.ok(!/=>|\blet\s|\bconst\s|`/.test(src), k + " ES3");
  });
  assert.ok(!/=>|\blet\s|\bconst\s|`/.test(code(fs.readFileSync(path.join(ROOT, "core", "core.jsx"), "utf-8"))), "core ES3");
});
